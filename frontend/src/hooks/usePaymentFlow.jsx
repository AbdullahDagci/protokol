import { useState, useEffect, useRef, useCallback } from 'react';
import api from '../utils/api';
import { useNotification } from './useNotification';
import { useSocket } from './useSocket';

/**
 * Merkezi ödeme akışı hook'u — ANPR ve Control Center BranchDetail ortak kullanır.
 *
 * Sunar:
 *   - exitResult: { plate, amount, entryTime, exitTime, vehicleLogId, paymentStatus, paymentError, hasExemption, branchName, duration }
 *   - activePayments: { [vehicleLogId]: 'waiting'|'failed'|'completed' }
 *   - paymentElapsed: saniye (ödeme waiting iken sayaç)
 *   - startPayment(row, options): api.retryPayment + modal aç
 *   - closeModal(): modal kapat (autoCharge arka planda devam)
 *   - openInterventionModal(target): autoCharge iptal + istisna modalını aç (callback ile)
 *   - clearState(): tümünü sıfırla
 *
 * Socket dinleyicileri:
 *   - payment (completed) → modal success + başarılı toast
 *   - payment-failed (paused:true) → sessizce temizle (müdahale)
 *   - payment-failed (paused:false) → modal fail + hata toast
 */
export function usePaymentFlow({ defaultBranchName = '', onReload, getBranchName } = {}) {
  const notify = useNotification();
  const { lastEvent } = useSocket();

  const [exitResult, setExitResult] = useState(null);
  const [activePayments, setActivePayments] = useState({});
  const [paymentElapsed, setPaymentElapsed] = useState(0);

  const exitResultRef = useRef(null);
  const paymentStartsRef = useRef({}); // { vehicleLogId: startTimestamp }

  useEffect(() => { exitResultRef.current = exitResult; }, [exitResult]);

  // İstisna (notes) çıkarıcı
  const parseExemption = (notes) => {
    if (!notes) return null;
    const m = /\[İstisna:\s*([^\]]+)\]/i.exec(notes);
    if (!m) return null;
    return m[1].split(/\s*[(—\-–]/)[0].trim();
  };

  // Sayaç — startTime'dan elapsed hesaplar (modal kapanıp açılsa bile devam)
  useEffect(() => {
    if (exitResult?.paymentStatus !== 'waiting' || !exitResult?.vehicleLogId) {
      setPaymentElapsed(0);
      return;
    }
    const vid = exitResult.vehicleLogId;
    if (!paymentStartsRef.current[vid]) paymentStartsRef.current[vid] = Date.now();
    const startTime = paymentStartsRef.current[vid];
    setPaymentElapsed(Math.floor((Date.now() - startTime) / 1000));
    const t = setInterval(() => setPaymentElapsed(Math.floor((Date.now() - startTime) / 1000)), 1000);
    return () => clearInterval(t);
  }, [exitResult?.vehicleLogId, exitResult?.paymentStatus]);

  // Socket: payment-completed → modal başarılı
  useEffect(() => {
    if (!lastEvent || lastEvent.type !== 'payment') return;
    const data = lastEvent.data;
    if (!data?.vehicleLogId) return;
    delete paymentStartsRef.current[data.vehicleLogId];
    setActivePayments(prev => ({ ...prev, [data.vehicleLogId]: 'completed' }));
    if (exitResultRef.current?.vehicleLogId === data.vehicleLogId) {
      setExitResult(prev => prev ? { ...prev, paymentStatus: 'completed', paymentError: null } : prev);
      notify.success(`${exitResultRef.current?.plate || ''} — Ödeme alındı: ₺${data.amount}`);
      setTimeout(() => setExitResult(null), 3000);
    }
    onReload?.();
  }, [lastEvent]);

  // Socket: payment-failed → modal hata veya sessiz iptal (paused)
  useEffect(() => {
    if (!lastEvent || lastEvent.type !== 'payment-failed') return;
    const data = lastEvent.data;
    if (!data?.vehicleLogId) return;
    delete paymentStartsRef.current[data.vehicleLogId];

    // Operatör müdahalesi veya başka ödeme başlatıldı (paused) → sessizce temizle
    if (data.paused) {
      setActivePayments(prev => { const next = { ...prev }; delete next[data.vehicleLogId]; return next; });
      onReload?.();
      return;
    }

    setActivePayments(prev => ({ ...prev, [data.vehicleLogId]: 'failed' }));
    if (exitResultRef.current?.vehicleLogId === data.vehicleLogId) {
      setExitResult(prev => prev ? { ...prev, paymentStatus: 'failed', paymentError: data.error || 'Ödeme başarısız' } : prev);
      notify.error(`Ödeme başarısız: ${data.error || 'Bilinmeyen hata'}`);
    }
    onReload?.();
  }, [lastEvent]);

  // Ödeme Al — yeni autoCharge başlat veya mevcut modali tekrar aç
  const startPayment = useCallback(async (row) => {
    if (!row?.id || !row?.amount) return;
    const branchName = getBranchName?.(row) ?? row.branchName ?? defaultBranchName;
    const hasExemption = !!parseExemption(row.notes);

    // Aktif ödeme varsa sadece modal'ı tekrar aç (yeni autoCharge başlatma)
    const existing = activePayments[row.id];
    if (existing === 'waiting') {
      setExitResult({
        type: 'exit', plate: row.plateNumber, branchName,
        entryTime: row.entryTime, exitTime: row.exitTime || new Date().toISOString(),
        duration: row.duration, amount: row.amount,
        requiresPayment: true, vehicleLogId: row.id, paymentStatus: 'waiting', hasExemption,
      });
      return;
    }

    setExitResult({
      type: 'exit', plate: row.plateNumber, branchName,
      entryTime: row.entryTime, exitTime: row.exitTime || new Date().toISOString(),
      duration: row.duration, amount: row.amount,
      requiresPayment: true, vehicleLogId: row.id, paymentStatus: 'waiting', hasExemption,
    });
    setActivePayments(prev => ({ ...prev, [row.id]: 'waiting' }));

    try {
      await api.retryPayment(row.id);
      notify.info('Ödeme başlatıldı — kartı okutun');
    } catch (err) {
      setExitResult(prev => prev ? { ...prev, paymentStatus: 'failed', paymentError: err.message } : prev);
      setActivePayments(prev => ({ ...prev, [row.id]: 'failed' }));
      notify.error(err.message || 'Ödeme hatası');
    }
  }, [activePayments, getBranchName, defaultBranchName, notify]);

  // Modal X ile kapat — autoCharge arka planda devam eder
  const closeModal = useCallback(() => {
    setExitResult(null);
  }, []);

  // Müdahale Et → pauseAutoCharge çağır, sonra callback
  const pauseAndIntervene = useCallback(async (onReady) => {
    const current = exitResultRef.current;
    if (!current?.vehicleLogId) return;
    try { await api.pauseAutoCharge(current.vehicleLogId); } catch (_) {}
    onReady?.({
      id: current.vehicleLogId,
      plateNumber: current.plate,
      entryTime: current.entryTime,
      amount: current.amount,
    });
  }, []);

  // State'i tamamen temizle (shift kapat, sayfa değişimi vb.)
  const clearState = useCallback(() => {
    setExitResult(null);
    setActivePayments({});
    setPaymentElapsed(0);
    paymentStartsRef.current = {};
  }, []);

  return {
    exitResult,
    setExitResult,
    activePayments,
    setActivePayments,
    paymentElapsed,
    parseExemption,
    startPayment,
    closeModal,
    pauseAndIntervene,
    clearState,
  };
}
