import { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, Search, X, Check } from 'lucide-react';

/**
 * SearchableSelect — aranabilir dropdown
 *
 * Kullanım:
 *   <SearchableSelect
 *     value={form.branchId}
 *     onChange={(v) => setForm({...form, branchId: v})}
 *     options={branches.map(b => ({ value: b.id, label: b.name }))}
 *     placeholder="Şube seçin"
 *     searchPlaceholder="Şube ara..."
 *   />
 *
 * options: [{ value, label, description?, disabled?, group? }]
 *
 * Props:
 *   - value, onChange (tek seçim)
 *   - options: { value, label, description?, disabled?, group? }[]
 *   - placeholder: seçim yokken tetikleyicide gösterilir
 *   - searchPlaceholder: arama input placeholder
 *   - emptyMessage: arama sonucu boşsa
 *   - disabled, className, style: dış kontrol
 *   - clearable: true ise X butonu çıkar (tümünü temizle)
 *   - renderOption: (opt) => JSX — özel satır
 */
export default function SearchableSelect({
  value,
  onChange,
  options = [],
  placeholder = 'Seçin',
  searchPlaceholder = 'Ara...',
  emptyMessage = 'Sonuç yok',
  disabled = false,
  className = 'form-select',
  style,
  clearable = false,
  renderOption,
  autoOpenOnFocus = false,
  portal = false,
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [highlight, setHighlight] = useState(-1);
  const [coords, setCoords] = useState(null); // portal modu için
  const triggerRef = useRef(null);
  const dropdownRef = useRef(null);
  const searchRef = useRef(null);
  const itemsRef = useRef([]);

  const selected = useMemo(() => options.find((o) => o.value === value), [options, value]);

  const filtered = useMemo(() => {
    const q = (search || '').trim().toLowerCase().replace(/\s+/g, '');
    if (!q) return options;
    return options.filter((o) => {
      const label = (o.label || '').toString().toLowerCase().replace(/\s+/g, '');
      const desc = (o.description || '').toString().toLowerCase().replace(/\s+/g, '');
      const group = (o.group || '').toString().toLowerCase();
      return label.includes(q) || desc.includes(q) || group.includes(q);
    });
  }, [options, search]);

  // outside click
  useEffect(() => {
    if (!open) return;
    const onDown = (e) => {
      if (triggerRef.current?.contains(e.target)) return;
      if (dropdownRef.current?.contains(e.target)) return;
      setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  // açılışta arama input'una odaklan
  useEffect(() => {
    if (open) {
      setTimeout(() => searchRef.current?.focus(), 10);
      const idx = filtered.findIndex((o) => o.value === value);
      setHighlight(idx >= 0 ? idx : 0);
    } else {
      setSearch('');
      setHighlight(-1);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // highlight scroll into view
  useEffect(() => {
    if (highlight < 0) return;
    const el = itemsRef.current[highlight];
    if (el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest' });
  }, [highlight]);

  // portal modu için koordinat hesapla
  useEffect(() => {
    if (!open || !portal) return;
    const update = () => {
      const r = triggerRef.current?.getBoundingClientRect();
      if (r) setCoords({ top: r.bottom + 4, left: r.left, width: r.width });
    };
    update();
    window.addEventListener('scroll', update, true);
    window.addEventListener('resize', update);
    return () => {
      window.removeEventListener('scroll', update, true);
      window.removeEventListener('resize', update);
    };
  }, [open, portal]);

  const select = useCallback((opt) => {
    if (opt.disabled) return;
    onChange(opt.value);
    setOpen(false);
  }, [onChange]);

  const onKey = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); setOpen(false); return; }
    if (e.key === 'ArrowDown') { e.preventDefault(); setHighlight((h) => Math.min(h + 1, filtered.length - 1)); return; }
    if (e.key === 'ArrowUp') { e.preventDefault(); setHighlight((h) => Math.max(h - 1, 0)); return; }
    if (e.key === 'Home') { e.preventDefault(); setHighlight(0); return; }
    if (e.key === 'End') { e.preventDefault(); setHighlight(filtered.length - 1); return; }
    if (e.key === 'Enter' && filtered[highlight]) {
      e.preventDefault();
      select(filtered[highlight]);
    }
  };

  const clear = (e) => {
    e.stopPropagation();
    onChange('');
  };

  // Dropdown içerik
  const dropdownContent = (
    <div
      ref={dropdownRef}
      style={{
        position: portal ? 'fixed' : 'absolute',
        top: portal ? coords?.top : 'calc(100% + 4px)',
        left: portal ? coords?.left : 0,
        width: portal ? coords?.width : '100%',
        zIndex: 10002,
        background: 'var(--bg-card, #1e293b)',
        border: '1px solid var(--border)',
        borderRadius: 8,
        boxShadow: '0 8px 24px rgba(0,0,0,0.35), 0 0 0 1px rgba(255,255,255,0.04)',
        overflow: 'hidden',
        maxHeight: 300,
        display: 'flex',
        flexDirection: 'column',
      }}
      onKeyDown={onKey}
    >
      <div style={{ padding: 6, borderBottom: '1px solid var(--border)', position: 'relative' }}>
        <Search size={13} style={{ position: 'absolute', left: 14, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)', pointerEvents: 'none' }} />
        <input
          ref={searchRef}
          type="text"
          value={search}
          onChange={(e) => { setSearch(e.target.value); setHighlight(0); }}
          onKeyDown={onKey}
          placeholder={searchPlaceholder}
          style={{
            width: '100%',
            padding: '6px 10px 6px 28px',
            fontSize: 13,
            background: 'var(--bg-input, rgba(0,0,0,0.2))',
            border: '1px solid var(--border)',
            borderRadius: 5,
            color: 'var(--text-primary)',
            fontFamily: 'inherit',
            outline: 'none',
          }}
        />
      </div>
      <div style={{ overflowY: 'auto', flex: 1, padding: 4 }}>
        {filtered.length === 0 ? (
          <div style={{ padding: '16px 12px', textAlign: 'center', color: 'var(--text-muted)', fontSize: 12 }}>{emptyMessage}</div>
        ) : (
          filtered.map((opt, i) => {
            const isSelected = opt.value === value;
            const isHighlight = i === highlight;
            return (
              <div
                key={opt.value ?? i}
                ref={(el) => (itemsRef.current[i] = el)}
                onClick={() => select(opt)}
                onMouseEnter={() => setHighlight(i)}
                style={{
                  padding: '7px 10px',
                  fontSize: 13,
                  borderRadius: 5,
                  cursor: opt.disabled ? 'not-allowed' : 'pointer',
                  opacity: opt.disabled ? 0.5 : 1,
                  background: isHighlight ? 'rgba(14,165,233,0.12)' : 'transparent',
                  color: isSelected ? 'var(--accent-cyan)' : 'var(--text-primary)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  fontWeight: isSelected ? 700 : 500,
                }}
              >
                {renderOption ? renderOption(opt) : (
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{opt.label}</div>
                    {opt.description && (
                      <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 1 }}>{opt.description}</div>
                    )}
                  </div>
                )}
                {isSelected && <Check size={14} style={{ color: 'var(--accent-cyan)', flexShrink: 0 }} />}
              </div>
            );
          })
        )}
      </div>
    </div>
  );

  return (
    <div style={{ position: 'relative', width: '100%', ...style }}>
      <div
        ref={triggerRef}
        className={className}
        onClick={() => !disabled && setOpen((o) => !o)}
        tabIndex={disabled ? -1 : 0}
        onKeyDown={(e) => {
          if (disabled) return;
          if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown') {
            e.preventDefault();
            setOpen(true);
          } else if (e.key === 'Escape') {
            setOpen(false);
          }
        }}
        style={{
          cursor: disabled ? 'not-allowed' : 'pointer',
          opacity: disabled ? 0.6 : 1,
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          paddingRight: 28,
          position: 'relative',
          userSelect: 'none',
        }}
      >
        <span style={{
          flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
          color: selected ? 'var(--text-primary)' : 'var(--text-muted)',
        }}>
          {selected ? selected.label : placeholder}
        </span>
        {clearable && selected && !disabled && (
          <X size={14} style={{ color: 'var(--text-muted)', cursor: 'pointer', flexShrink: 0 }} onClick={clear} />
        )}
        <ChevronDown
          size={14}
          style={{
            color: 'var(--text-muted)',
            flexShrink: 0,
            position: 'absolute',
            right: 10,
            top: '50%',
            transform: `translateY(-50%) rotate(${open ? 180 : 0}deg)`,
            transition: 'transform 0.15s',
          }}
        />
      </div>
      {open && !portal && dropdownContent}
      {open && portal && coords && createPortal(dropdownContent, document.body)}
    </div>
  );
}
