const BASE_URL = import.meta.env.VITE_API_URL || '/api';

class ApiClient {
  constructor() {
    this.token = localStorage.getItem('parknet_token');
  }

  setToken(token) {
    this.token = token;
    if (token) localStorage.setItem('parknet_token', token);
    else localStorage.removeItem('parknet_token');
  }

  getToken() {
    return this.token || localStorage.getItem('parknet_token');
  }

  async request(method, path, body = null, { timeout = 30000 } = {}) {
    const headers = { 'Content-Type': 'application/json' };
    const token = this.getToken();
    if (token) headers['Authorization'] = `Bearer ${token}`;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeout);

    const opts = { method, headers, signal: controller.signal };
    if (body) opts.body = JSON.stringify(body);

    let res;
    try {
      res = await fetch(`${BASE_URL}${path}`, opts);
    } catch (err) {
      clearTimeout(timeoutId);
      if (err.name === 'AbortError') {
        throw new Error('Istek zaman asimina ugradi. Lutfen tekrar deneyin.');
      }
      throw new Error('Sunucuya baglanilamiyor. Internet baglantinizi kontrol edin.');
    } finally {
      clearTimeout(timeoutId);
    }

    if (res.status === 401 && !path.startsWith('/auth/login')) {
      this.setToken(null);
      window.location.href = '/login';
      throw new Error('Oturum süresi doldu');
    }

    const data = await res.json();
    if (!res.ok) {
      const err = new Error(data.error || 'İstek başarısız');
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  get(path) { return this.request('GET', path); }
  post(path, body) { return this.request('POST', path, body); }
  put(path, body) { return this.request('PUT', path, body); }
  del(path) { return this.request('DELETE', path); }

  async upload(path, formData) {
    const token = this.getToken();
    const headers = {};
    if (token) headers['Authorization'] = `Bearer ${token}`;
    const res = await fetch(`${BASE_URL}${path}`, { method: 'POST', headers, body: formData });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  }

  // Auth
  async login(email, password) {
    const data = await this.post('/auth/login', { email, password });
    // OTP kapalıysa direkt token döner
    if (data.token) this.setToken(data.token);
    return data;
  }

  async verifyOtp(tempToken, code) {
    const data = await this.post('/auth/verify-otp', { tempToken, code });
    if (data.token) this.setToken(data.token);
    return data;
  }

  async resendOtp(tempToken) {
    return this.post('/auth/resend-otp', { tempToken });
  }

  logout() {
    this.setToken(null);
    window.location.href = '/login';
  }

  // Dashboard
  getStats() { return this.get('/dashboard/stats'); }
  getHourly() { return this.get('/dashboard/hourly'); }
  getRevenue(days = 7) { return this.get(`/dashboard/revenue?days=${days}`); }

  // Branches
  getBranches() { return this.get('/branches'); }
  createBranch(data) { return this.post('/branches', data); }
  updateBranch(id, data) { return this.put(`/branches/${id}`, data); }
  deleteBranch(id) { return this.del(`/branches/${id}`); }
  getBranchStats(id) { return this.get(`/branches/${id}/stats`); }
  getBranchQr(id) { return this.get(`/branches/${id}/qr?format=json`); }

  // Vehicles
  getActiveVehicles(branchId) { return this.get(`/vehicles${branchId ? `?branchId=${branchId}` : ''}`); }
  getVehicleLogs(params = {}) {
    const qs = new URLSearchParams(params).toString();
    return this.get(`/vehicles/logs?${qs}`);
  }
  vehicleEntry(data) { return this.post('/vehicles/entry', data); }
  deleteVehicleLog(id) { return this.del(`/vehicles/${id}`); }
  // data: { vehicleLogId, exemptionType?: ExemptionType.code (ör. GAZI, SEHIT_YAKINI, ENGELLI), exemptionNote?: string }
  vehicleExit(data) { return this.post('/vehicles/exit', data); }
  vehicleExitPreview(vehicleLogId) { return this.get(`/vehicles/exit-preview/${vehicleLogId}`); }
  vehicleRetroactivePreview({ branchId, plateNumber, minutesBack }) {
    const qs = new URLSearchParams({ branchId, plateNumber, minutesBack: String(minutesBack) }).toString();
    return this.get(`/vehicles/retroactive-preview?${qs}`);
  }

  // Exemption Types (Gazi, Şehit Yakını, Engelli vb.)
  getExemptionTypes(all = false) { return this.get(`/exemption-types${all ? '?all=1' : ''}`); }
  createExemptionType(data) { return this.post('/exemption-types', data); }
  updateExemptionType(id, data) { return this.put(`/exemption-types/${id}`, data); }
  deleteExemptionType(id) { return this.delete(`/exemption-types/${id}`); }
  searchPlate(plate) { return this.get(`/vehicles/search?plate=${encodeURIComponent(plate)}`); }
  editPlate(vehicleLogId, newPlateNumber) { return this.put('/vehicles/edit-plate', { vehicleLogId, newPlateNumber }); }

  // Subscribers
  getSubscribers(params = {}) {
    const qs = new URLSearchParams(params).toString();
    return this.get(`/subscribers?${qs}`);
  }
  createSubscriber(data) { return this.post('/subscribers', data); }
  updateSubscriber(id, data) { return this.put(`/subscribers/${id}`, data); }
  deleteSubscriber(id) { return this.del(`/subscribers/${id}`); }
  renewSubscriber(id, months = 1) { return this.post(`/subscribers/${id}/renew`, { months }); }
  subscriberPayWithValidator(data) { return this.post('/subscribers/pay-with-validator', data); }
  bulkImportSubscribers(file, branchId, tariffId) {
    const fd = new FormData();
    fd.append('file', file);
    fd.append('branchId', branchId);
    fd.append('tariffId', tariffId);
    return this.upload('/subscribers/bulk-import', fd);
  }
  getExpiringSubscribers(days = 7) { return this.get(`/subscribers/expiring?days=${days}`); }
  getSubscriberInvoices(id) { return this.get(`/subscribers/${id}/invoices`); }

  // Tariffs
  getTariffs() { return this.get('/tariffs'); }
  createTariff(data) { return this.post('/tariffs', data); }
  updateTariff(id, data) { return this.put(`/tariffs/${id}`, data); }
  deleteTariff(id) { return this.del(`/tariffs/${id}`); }

  // Tariff Time Rules
  getTimeRules(tariffId) { return this.get(`/tariffs/${tariffId}/time-rules`); }
  createTimeRule(tariffId, data) { return this.post(`/tariffs/${tariffId}/time-rules`, data); }
  updateTimeRule(tariffId, ruleId, data) { return this.put(`/tariffs/${tariffId}/time-rules/${ruleId}`, data); }
  deleteTimeRule(tariffId, ruleId) { return this.del(`/tariffs/${tariffId}/time-rules/${ruleId}`); }
  previewPrice(tariffId, params) { return this.get(`/tariffs/${tariffId}/preview?${new URLSearchParams(params)}`); }

  // Payments
  getPayments(params = {}) {
    const qs = new URLSearchParams(params).toString();
    return this.get(`/payments?${qs}`);
  }
  recordPayment(data) { return this.post('/payments/record', data); }
  checkPaymentStatus(vehicleLogId) { return this.get(`/payments/check/${vehicleLogId}`); }
  getDailyReport(branchId, date, type) {
    const params = {};
    if (branchId) params.branchId = branchId;
    if (date) params.date = date;
    if (type) params.type = type;
    return this.get(`/payments/daily-report?${new URLSearchParams(params)}`);
  }
  getMonthlyReport(params) { return this.get(`/payments/monthly-report?${new URLSearchParams(params)}`); }
  getDashboardSummary(params) { return this.get(`/payments/dashboard-summary?${new URLSearchParams(params)}`); }
  getReconciliationReport(params) { return this.get(`/payments/reconciliation?${new URLSearchParams(params)}`); }
  getKentkartDailyReconciliation(params) { return this.get(`/payments/kentkart-daily-reconciliation?${new URLSearchParams(params)}`); }
  getIzibizInvoiceList(params) { return this.get(`/payments/izibiz-invoices?${new URLSearchParams(params)}`); }
  getBranchComparison(params = {}) { return this.get(`/dashboard/branch-comparison?${new URLSearchParams(params)}`); }
  downloadDailyReport(params) {
    const qs = new URLSearchParams(params).toString();
    const token = this.getToken();
    const url = `${BASE_URL}/payments/daily-report/export?${qs}`;
    return fetch(url, { headers: { Authorization: `Bearer ${token}` } }).then(async r => {
      if (!r.ok) throw new Error('Rapor indirilemedi');
      const blob = await r.blob();
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = `rapor-${params.date || 'bugun'}.${params.format === 'pdf' ? 'pdf' : 'xlsx'}`;
      link.click();
    });
  }

  // System Logs
  getLogs(params = {}) {
    const qs = new URLSearchParams(params).toString();
    return this.get(`/logs?${qs}`);
  }

  // Users (Admin)
  getUsers() { return this.get('/auth/users'); }
  registerUser(data) { return this.post('/auth/register', data); }
  updateUser(id, data) { return this.put(`/auth/users/${id}`, data); }
  deleteUser(id) { return this.del(`/auth/users/${id}`); }

  // Free Plates
  getFreePlates(params = {}) {
    const qs = new URLSearchParams(params).toString();
    return this.get(`/free-plates?${qs}`);
  }
  createFreePlate(data) { return this.post('/free-plates', data); }
  updateFreePlate(id, data) { return this.put(`/free-plates/${id}`, data); }
  deleteFreePlate(id) { return this.del(`/free-plates/${id}`); }
  bulkImportFreePlates(file, branchId) {
    const fd = new FormData();
    fd.append('file', file);
    if (branchId) fd.append('branchId', branchId);
    return this.upload('/free-plates/bulk-import', fd);
  }

  // Kurumlar & Şirketler (kademeli: kurum → şirket)
  getInstitutions(withCompanies = false) {
    return this.get(`/institutions${withCompanies ? '?withCompanies=1' : ''}`);
  }
  getCompanies(institutionId) { return this.get(`/institutions/${institutionId}/companies`); }
  createInstitution(data) { return this.post('/institutions', data); }
  updateInstitution(id, data) { return this.put(`/institutions/${id}`, data); }
  deleteInstitution(id) { return this.del(`/institutions/${id}`); }
  createCompany(institutionId, data) { return this.post(`/institutions/${institutionId}/companies`, data); }
  updateCompany(companyId, data) { return this.put(`/institutions/companies/${companyId}`, data); }
  deleteCompany(companyId) { return this.del(`/institutions/companies/${companyId}`); }

  // Geçiş Raporu (tarih aralığı + Excel export)
  getPassageReport(params = {}) {
    const qs = new URLSearchParams(params).toString();
    return this.get(`/vehicles/report?${qs}`);
  }
  async exportPassageReport(params = {}) {
    const q = new URLSearchParams();
    if (params.branchId) q.set('branchId', params.branchId);
    if (params.startDate) q.set('startDate', params.startDate);
    if (params.endDate) q.set('endDate', params.endDate);
    if (params.plate) q.set('plate', params.plate);
    q.set('_t', Date.now());
    const token = this.getToken();
    const res = await fetch(`${BASE_URL}/vehicles/report/export?${q.toString()}`, {
      headers: { 'Authorization': `Bearer ${token}` },
      cache: 'no-store',
    });
    if (!res.ok) throw new Error('Excel indirme başarısız');
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const cd = res.headers.get('content-disposition') || '';
    const m = cd.match(/filename="?([^"]+)"?/);
    a.download = m ? m[1] : 'Gecis_Raporu.xlsx';
    document.body.appendChild(a); a.click(); a.remove();
    URL.revokeObjectURL(url);
  }

  // Blacklist
  getBlacklist(params = {}) {
    const qs = new URLSearchParams(params).toString();
    return this.get(`/blacklist?${qs}`);
  }
  createBlacklistEntry(data) { return this.post('/blacklist', data); }
  updateBlacklistEntry(id, data) { return this.put(`/blacklist/${id}`, data); }
  deleteBlacklistEntry(id) { return this.del(`/blacklist/${id}`); }
  bulkImportBlacklist(file, branchId) {
    const fd = new FormData();
    fd.append('file', file);
    if (branchId) fd.append('branchId', branchId);
    return this.upload('/blacklist/bulk-import', fd);
  }
  blacklistOverride(data) { return this.post('/control-center/blacklist-override', data); }
  blacklistExitCharge(data) { return this.post('/control-center/blacklist-exit-charge', data); }

  // Car Wash
  getCarWashDiscounts(params = {}) {
    const qs = new URLSearchParams(params).toString();
    return this.get(`/car-wash?${qs}`);
  }
  createCarWashDiscount(data) { return this.post('/car-wash', data); }
  cancelCarWashDiscount(id) { return this.del(`/car-wash/${id}`); }

  // Gates
  getGates(branchId) { return this.get(`/gates${branchId ? `?branchId=${branchId}` : ''}`); }
  createGate(data) { return this.post('/gates', data); }
  updateGate(id, data) { return this.put(`/gates/${id}`, data); }
  deleteGate(id) { return this.del(`/gates/${id}`); }

  // Hikvision
  getCameras() { return this.get('/hikvision/cameras'); }
  createCamera(data) { return this.post('/hikvision/cameras', data); }
  updateCamera(id, data) { return this.put(`/hikvision/cameras/${id}`, data); }
  testCamera(id) { return this.post(`/hikvision/cameras/${id}/test`); }
  testCameraPush(id, serverIp) { return this.post(`/hikvision/cameras/${id}/test-push`, { serverIp }); }
  syncWhitelist(id) { return this.post(`/hikvision/cameras/${id}/sync-whitelist`); }
  openBarrier(id) { return this.post(`/hikvision/cameras/${id}/open-barrier`); }
  closeBarrier(id) { return this.post(`/hikvision/cameras/${id}/close-barrier`); }
  getCameraSnapshotUrl(cameraId) {
    const token = this.getToken();
    return `${BASE_URL}/hikvision/cameras/${cameraId}/snapshot?token=${encodeURIComponent(token)}&t=${Date.now()}`;
  }
  getCameraStreamUrl(cameraId, channel = 102) {
    // Kanal 102 varsayılan — MJPEG codec için ayrılmış alt akış
    const token = this.getToken();
    return `${BASE_URL}/hikvision/cameras/${cameraId}/stream?token=${encodeURIComponent(token)}&channel=${channel}`;
  }
  getBridgeProxyUrl(gateId) {
    const token = this.getToken();
    const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
    return `${proto}://${window.location.host}/ws/bridge/${gateId}?token=${encodeURIComponent(token)}`;
  }
  getAnprEvents(params = {}) {
    const qs = new URLSearchParams(params).toString();
    return this.get(`/hikvision/events?${qs}`);
  }

  // Kontrol Merkezi
  getControlCenterOverview() { return this.get('/control-center/overview'); }
  getControlCenterAlerts() { return this.get('/control-center/alerts'); }
  claimAlert(id) { return this.post(`/control-center/alerts/${id}/claim`); }
  resolveAlert(id, resolution) { return this.post(`/control-center/alerts/${id}/resolve`, { resolution }); }
  getRecentEvents() { return this.get('/control-center/events/recent'); }
  openBarrierRemote(cameraId, reason) { return this.post('/control-center/barrier/open', { cameraId, reason }); }
  closeBarrierRemote(cameraId, reason) { return this.post('/control-center/barrier/close', { cameraId, reason }); }
  forceExit(vehicleLogId, reason) { return this.post('/control-center/force-exit', { vehicleLogId, reason }); }
  editPlateRemote(vehicleLogId, newPlateNumber) { return this.put('/control-center/edit-plate', { vehicleLogId, newPlateNumber }); }
  retryPayment(vehicleLogId, gateId) { return this.post('/control-center/retry-payment', { vehicleLogId, gateId }); }
  pauseAutoCharge(vehicleLogId) { return this.post('/control-center/pause-autocharge', { vehicleLogId }); }
  cancelAllAutoCharges(branchId) { return this.post('/control-center/cancel-all-autocharges', { branchId }); }
  applyExemption(vehicleLogId, exemptionType, exemptionNote) { return this.post('/control-center/apply-exemption', { vehicleLogId, exemptionType, exemptionNote }); }
  reportPaymentFailure(data) { return this.post('/control-center/report-payment-failure', data); }
  // data: { alertId?, plateNumber, action: 'entry'|'exit'|'retroactive-exit', cameraId?,
  //         exemptionType?: ExemptionType.code, exemptionNote?, entryAgeMinutes? (retroactive-exit için) }
  manualPlateAction(data) { return this.post('/control-center/manual-plate-action', data); }
  getParkedVehicles(branchId, search) { return this.get(`/control-center/branch/${branchId}/parked-vehicles${search ? `?search=${encodeURIComponent(search)}` : ''}`); }
  getAlertHistory(params = {}) {
    const qs = new URLSearchParams(params).toString();
    return this.get(`/control-center/alerts/history?${qs}`);
  }
  getOperators() { return this.get('/control-center/operators'); }

  // Abone Kayıt (Public - auth gerektirmez)
  getPublicBranches() { return this.get('/subscription-registration/branches'); }
  getPublicTariffs() { return this.get('/subscription-registration/tariffs'); }
  registerSubscription(data) { return this.post('/subscription-registration/register', data); }
  checkSubscriptionStatus(plate) { return this.get(`/subscription-registration/status/${encodeURIComponent(plate)}`); }
  renewSubscription(subscriberId, tariffId) { return this.post(`/subscription-registration/renew/${subscriberId}`, { tariffId }); }
  cancelRenewal(subscriberId) { return this.del(`/subscription-registration/renew/${subscriberId}`); }
  getSubscriptionHistory(plate) { return this.get(`/subscription-registration/history/${encodeURIComponent(plate)}`); }

  // Abone Aktivasyon & Onay
  activateSubscriber(id, data) { return this.post(`/subscribers/${id}/activate`, data); }
  approveSubscriber(id) { return this.post(`/subscribers/${id}/approve`, {}); }
  unapproveSubscriber(id) { return this.post(`/subscribers/${id}/unapprove`, {}); }

  // Toplu SMS
  bulkSmsPreview(data) { return this.post('/bulk-sms/preview', data); }
  bulkSmsSend(data) { return this.post('/bulk-sms/send', data); }
  bulkSmsLogs(params = {}) { return this.get(`/bulk-sms/logs?${new URLSearchParams(params)}`); }
  getSmsTemplates() { return this.get('/sms-templates'); }
  createSmsTemplate(data) { return this.post('/sms-templates', data); }
  updateSmsTemplate(id, data) { return this.put(`/sms-templates/${id}`, data); }
  deleteSmsTemplate(id) { return this.del(`/sms-templates/${id}`); }
  previewSmsTemplate(data) { return this.post('/sms-templates/preview', data); }

  // İyzico Online Ödeme
  initiateSubscriptionPayment(subscriberId, billing) { return this.post(`/subscription-registration/payment/initiate/${subscriberId}`, { billing }); }
  getSubscriptionPaymentStatus(subscriberId) { return this.get(`/subscription-registration/payment/status/${subscriberId}`); }

  // E-Fatura
  getInvoices(params = {}) {
    const q = new URLSearchParams(params).toString();
    return this.get(`/invoices${q ? `?${q}` : ''}`);
  }
  async exportInvoicesExcel(params = {}) {
    const q = new URLSearchParams();
    if (params.branchId) q.set('branchId', params.branchId);
    if (params.status) q.set('status', params.status);
    if (params.startDate) q.set('startDate', params.startDate);
    if (params.endDate) q.set('endDate', params.endDate);
    if (params.dateField) q.set('dateField', params.dateField);
    q.set('_t', Date.now()); // cache buster
    const token = this.getToken();
    const res = await fetch(`${BASE_URL}/invoices/export?${q.toString()}`, {
      headers: { 'Authorization': `Bearer ${token}` },
      cache: 'no-store',
    });
    if (!res.ok) throw new Error('Excel indirme başarısız');
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const cd = res.headers.get('content-disposition') || '';
    const m = cd.match(/filename="?([^"]+)"?/);
    a.download = m ? m[1] : `Faturalar.xlsx`;
    document.body.appendChild(a); a.click(); a.remove();
    URL.revokeObjectURL(url);
  }
  getInvoiceStats(params = {}) {
    if (typeof params === 'string') params = { branchId: params }; // geriye uyum
    const q = new URLSearchParams();
    if (params.branchId) q.set('branchId', params.branchId);
    if (params.startDate) q.set('startDate', params.startDate);
    if (params.endDate) q.set('endDate', params.endDate);
    const qs = q.toString();
    return this.get(`/invoices/stats${qs ? `?${qs}` : ''}`);
  }
  getUninvoicedPayments(params = {}) {
    if (typeof params === 'string') params = { branchId: params }; // geriye dönük uyum
    const q = new URLSearchParams();
    if (params.branchId) q.set('branchId', params.branchId);
    if (params.limit != null) q.set('limit', params.limit);
    if (params.offset != null) q.set('offset', params.offset);
    if (params.startDate) q.set('startDate', params.startDate);
    if (params.endDate) q.set('endDate', params.endDate);
    if (params.paginated) q.set('paginated', '1');
    const qs = q.toString();
    return this.get(`/invoices/uninvoiced-payments${qs ? `?${qs}` : ''}`);
  }
  createInvoiceForPayment(paymentId, body = {}) { return this.post(`/invoices/create-for-payment/${paymentId}`, body); }
  retryInvoice(id) { return this.post(`/invoices/${id}/retry`); }
  updateAndRetryInvoice(id, data) { return this.post(`/invoices/${id}/update-and-retry`, data); }
  cancelInvoice(id) { return this.post(`/invoices/${id}/cancel`); }
  deliverInvoice(id) { return this.post(`/invoices/${id}/deliver`); }
  getInvoiceXmlUrl(id) { return `${BASE_URL}/invoices/${id}/xml`; }
  getInvoicePreviewUrl(id) {
    const token = this.getToken();
    return `${BASE_URL}/invoices/${id}/preview?token=${encodeURIComponent(token)}`;
  }
  getInvoicesByPlate(plate) { return this.get(`/invoices/by-plate/${encodeURIComponent(plate)}`); }
  reissueCorporateInvoice(id, data) { return this.post(`/invoices/${id}/reissue-corporate`, data); }
  reissuePersonalInvoice(id, data) { return this.post(`/invoices/${id}/reissue-personal`, data); }
  checkEFaturaUser(vkn) { return this.post('/invoices/check-efatura-user', { vkn }); }
  // İZİBİZ entegrasyonu aç/kapa (global ayar)
  getInvoiceSettings() { return this.get('/invoices/settings'); }
  setInvoiceSettings(data) { return this.put('/invoices/settings', data); }
  deliverInvoiceSms(id, phone) { return this.post(`/invoices/${id}/deliver-sms`, { phone }); }
  deliverInvoiceEmail(id, email) { return this.post(`/invoices/${id}/deliver-email`, { email }); }
  getInvoiceViewUrl(id) {
    const base = import.meta.env.VITE_PUBLIC_URL || window.location.origin;
    return `${base}/fatura/${id}`;
  }
}

export const api = new ApiClient();
export default api;
