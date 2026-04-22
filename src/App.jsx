import { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Snowflake, Thermometer, Monitor, Wind, Flame, Fan,
  Laptop, Lightbulb, Zap, Car, Camera, Upload, CheckCircle,
  Power, Leaf, Save, Lock, ChevronDown, ChevronUp, RotateCcw,
  Pencil, X, Check, RotateCcw as Reset,
} from 'lucide-react';
import {
  LineChart, Line, BarChart, Bar, PieChart, Pie, Cell,
  XAxis, YAxis, CartesianGrid, Tooltip, Legend,
  ResponsiveContainer, ReferenceArea,
} from 'recharts';

/* ═══════════════════════════════════════════════════════════
   COLOUR PALETTE
═══════════════════════════════════════════════════════════ */
const C = {
  bg: '#0A0A0F',
  card: '#12121A',
  mid: '#1A1A28',
  blue: '#00D4FF',
  green: '#00FF88',
  orange: '#FF6B35',
  red: '#FF3366',
  yellow: '#FFD700',
  muted: '#8888AA',
};

/* ═══════════════════════════════════════════════════════════
   RATE & DEVICE DEFAULTS
═══════════════════════════════════════════════════════════ */
const RATE_PER_KWH = 8.33; // ₹ per kWh (approx TNEB average)
const rphFromWatts = w => +((w / 1000) * RATE_PER_KWH).toFixed(4);

// Master default list — never mutated, used to reset overrides
const DEFAULT_DEVICES = [
  { id: 'ac',      name: 'Air Conditioner',  hint: '1.5 Ton AC',         watts: 1500, Icon: Snowflake,   maxUsageMinutes: 480  },
  { id: 'fridge',  name: 'Refrigerator',     hint: 'Always running',     watts: 150,  Icon: Thermometer, maxUsageMinutes: null },
  { id: 'tv',      name: 'LED Television',   hint: '32-inch Smart TV',   watts: 100,  Icon: Monitor,     maxUsageMinutes: null },
  { id: 'washer',  name: 'Washing Machine',  hint: 'Semi-automatic',     watts: 500,  Icon: Wind,        maxUsageMinutes: 90   },
  { id: 'heater',  name: 'Water Heater',     hint: 'Geyser / Boiler',    watts: 2000, Icon: Flame,       maxUsageMinutes: 30   },
  { id: 'fan',     name: 'Ceiling Fan',      hint: 'Standard fan',       watts: 75,   Icon: Fan,         maxUsageMinutes: null },
  { id: 'laptop',  name: 'Laptop Computer',  hint: 'Charging & use',     watts: 65,   Icon: Laptop,      maxUsageMinutes: null },
  { id: 'lights',  name: 'LED Lights (×5)',  hint: '5 bulbs × 10W',      watts: 50,   Icon: Lightbulb,   maxUsageMinutes: null },
  { id: 'micro',   name: 'Microwave Oven',   hint: '900W microwave',     watts: 900,  Icon: Zap,         maxUsageMinutes: null },
  { id: 'ev',      name: 'Electric Vehicle', hint: 'EV car charger',     watts: 3300, Icon: Car,         maxUsageMinutes: null },
  { id: 'iron',    name: 'Iron Box',         hint: 'Clothes iron',       watts: 1000, Icon: Zap,         maxUsageMinutes: 60   },
];

// Attach derived rph to each default
const withRph = list => list.map(d => ({ ...d, rph: rphFromWatts(d.watts) }));

/* ── useDevices hook — returns live merged devices + updater ── */
function useDevices() {
  // Persisted overrides: { [id]: { name?, hint?, watts?, maxUsageMinutes? } }
  const [overrides, setOverrides] = usePersistence('bsa_device_overrides', {});

  const devices = useMemo(() =>
    withRph(DEFAULT_DEVICES.map(d => ({
      ...d,
      ...(overrides[d.id] || {}),
      Icon: d.Icon, // Icon is a component, never serialised
    }))),
    [overrides]
  );

  const updateDevice = useCallback((id, patch) => {
    setOverrides(prev => ({
      ...prev,
      [id]: { ...(prev[id] || {}), ...patch },
    }));
  }, [setOverrides]);

  const resetDevice = useCallback((id) => {
    setOverrides(prev => { const n = { ...prev }; delete n[id]; return n; });
  }, [setOverrides]);

  const resetAll = useCallback(() => setOverrides({}), [setOverrides]);

  return { devices, updateDevice, resetDevice, resetAll };
}

// Thin compatibility shim so legacy code using DEVICES still resolves
// (useLiveCounter now receives deviceList as param instead)
const DEVICES = withRph(DEFAULT_DEVICES);

/* ═══════════════════════════════════════════════════════════
   TNEB TARIFF CALCULATION
═══════════════════════════════════════════════════════════ */
function calcBill(units) {
  if (units <= 100) return units * 3.50;
  if (units <= 200) return 100 * 3.50 + (units - 100) * 7.00;
  return 100 * 3.50 + 100 * 7.00 + (units - 200) * 10.00;
}

/* ═══════════════════════════════════════════════════════════
   PERSISTENCE HOOK  —  reads & writes localStorage
═══════════════════════════════════════════════════════════ */
function usePersistence(key, def) {
  const [state, setState] = useState(() => {
    try { const s = localStorage.getItem(key); return s ? JSON.parse(s) : def; }
    catch { return def; }
  });
  const set = useCallback((val) => {
    setState(prev => {
      const next = typeof val === 'function' ? val(prev) : val;
      try { localStorage.setItem(key, JSON.stringify(next)); } catch { }
      return next;
    });
  }, [key]);
  return [state, set];
}

/* ═══════════════════════════════════════════════════════════
   LIVE COUNTER HOOK  —  persists & compensates for away time
═══════════════════════════════════════════════════════════ */
// deviceList = live merged array from useDevices()
function useLiveCounter(activeDevices, deviceList) {
  const rph = useMemo(() =>
    activeDevices.reduce((s, id) => { const d = deviceList.find(d => d.id === id); return s + (d?.rph ?? 0); }, 0),
    [activeDevices, deviceList]);

  const [counter, setCounter] = useState(() => {
    try {
      const raw = localStorage.getItem('bsa_live');
      if (!raw) return 0;
      const { value, ts, devices } = JSON.parse(raw);
      const elapsedMs = Date.now() - ts;
      const awayRph = (devices || []).reduce((s, id) => {
        const d = DEVICES.find(d => d.id === id); return s + (d?.rph ?? 0);
      }, 0);
      const cappedMs = Math.min(elapsedMs, 86_400_000);
      return value + (awayRph / 3_600_000) * cappedMs;
    } catch { return 0; }
  });

  const counterRef = useRef(counter);
  counterRef.current = counter;
  const rphRef = useRef(rph);
  rphRef.current = rph;

  useEffect(() => {
    const iv = setInterval(() => {
      setCounter(c => c + (rphRef.current / 3_600_000) * 100);
    }, 100);
    return () => clearInterval(iv);
  }, []);

  useEffect(() => {
    const iv = setInterval(() => {
      try {
        localStorage.setItem('bsa_live', JSON.stringify({
          value: counterRef.current, ts: Date.now(), devices: activeDevices,
        }));
      } catch { }
    }, 5000);
    return () => clearInterval(iv);
  }, [activeDevices]);

  useEffect(() => {
    const save = () => {
      try {
        localStorage.setItem('bsa_live', JSON.stringify({
          value: counterRef.current, ts: Date.now(), devices: activeDevices,
        }));
      } catch { }
    };
    window.addEventListener('pagehide', save);
    window.addEventListener('beforeunload', save);
    return () => { window.removeEventListener('pagehide', save); window.removeEventListener('beforeunload', save); };
  }, [activeDevices]);

  return { counter, rph };
}

/* ═══════════════════════════════════════════════════════════
   TOAST  —  extended to support action buttons
═══════════════════════════════════════════════════════════ */
function useToast() {
  const [list, setList] = useState([]);
  const uid = useRef(0);

  const add = useCallback((icon, msg, dur = 5000, action = null) => {
    const id = ++uid.current;
    setList(p => [...p, { id, icon, msg, action }]);
    const timer = setTimeout(() => setList(p => p.filter(t => t.id !== id)), dur);
    return { id, clearTimer: () => clearTimeout(timer) };
  }, []);

  const rem = useCallback(id => setList(p => p.filter(t => t.id !== id)), []);

  return { list, add, rem };
}

function ToastStack({ list, rem }) {
  return (
    <div style={{ position: 'fixed', top: 72, right: 14, zIndex: 9999, display: 'flex', flexDirection: 'column', gap: 10, pointerEvents: 'none', maxWidth: 340 }}>
      <AnimatePresence>
        {list.map(t => (
          <motion.div key={t.id}
            initial={{ x: 360, opacity: 0 }} animate={{ x: 0, opacity: 1 }} exit={{ x: 360, opacity: 0 }}
            transition={{ type: 'spring', stiffness: 280, damping: 24 }}
            style={{
              background: C.card, border: `1px solid ${C.blue}33`, borderLeft: `4px solid ${C.blue}`,
              borderRadius: 14, padding: '14px 18px', color: '#fff', fontSize: 15,
              pointerEvents: 'all',
              display: 'flex', alignItems: 'flex-start', gap: 12, flexDirection: 'column',
            }}>
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, width: '100%' }}
              onClick={() => !t.action && rem(t.id)}
              style={{ cursor: t.action ? 'default' : 'pointer', display: 'flex', alignItems: 'flex-start', gap: 12, width: '100%' }}>
              <span style={{ fontSize: 22, flexShrink: 0 }}>{t.icon}</span>
              <span style={{ lineHeight: 1.6, flex: 1 }}>{t.msg}</span>
              {!t.action && <span style={{ color: C.muted, fontSize: 18, lineHeight: 1, flexShrink: 0, cursor: 'pointer' }} onClick={() => rem(t.id)}>×</span>}
            </div>
            {t.action && (
              <div style={{ display: 'flex', gap: 8, width: '100%' }}>
                <motion.button whileTap={{ scale: 0.96 }}
                  onClick={() => { t.action.onContinue(); rem(t.id); }}
                  style={{
                    flex: 1, background: `${C.green}1a`, border: `1.5px solid ${C.green}55`,
                    borderRadius: 10, padding: '9px 14px', color: C.green, fontWeight: 700,
                    fontSize: 13, cursor: 'pointer', fontFamily: 'inherit',
                  }}>
                  ✓ Continue Using
                </motion.button>
                <motion.button whileTap={{ scale: 0.96 }}
                  onClick={() => rem(t.id)}
                  style={{
                    flex: 1, background: `${C.muted}12`, border: `1px solid #ffffff0c`,
                    borderRadius: 10, padding: '9px 14px', color: C.muted, fontWeight: 600,
                    fontSize: 13, cursor: 'pointer', fontFamily: 'inherit',
                  }}>
                  Dismiss
                </motion.button>
              </div>
            )}
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
}

/* ═══════════════════════════════════════════════════════════
   SHARED UI ATOMS
═══════════════════════════════════════════════════════════ */
const Card = ({ children, accent, style = {} }) => (
  <div style={{
    background: C.card,
    border: `1px solid ${accent ? accent + '28' : '#ffffff0c'}`,
    borderRadius: 22, padding: '26px 24px',
    boxShadow: accent ? `0 2px 32px ${accent}0c` : 'none',
    ...style,
  }}>{children}</div>
);

const Heading = ({ children, sub }) => (
  <div style={{ marginBottom: 20 }}>
    <div style={{ color: '#fff', fontWeight: 800, fontSize: 22, lineHeight: 1.3 }}>{children}</div>
    {sub && <div style={{ color: C.muted, fontSize: 14, marginTop: 6, lineHeight: 1.75 }}>{sub}</div>}
  </div>
);

const Pill = ({ children, color }) => (
  <span style={{ background: `${color}18`, border: `1px solid ${color}44`, borderRadius: 20, padding: '4px 12px', color, fontWeight: 700, fontSize: 13 }}>{children}</span>
);

const StatBox = ({ label, value, sub, color }) => (
  <div style={{ background: C.card, border: '1px solid #ffffff0c', borderRadius: 18, padding: '22px' }}>
    <div style={{ color: C.muted, fontSize: 13, marginBottom: 8 }}>{label}</div>
    <div style={{ color: color || '#fff', fontSize: 30, fontWeight: 900, lineHeight: 1 }}>{value}</div>
    {sub && <div style={{ color: C.muted, fontSize: 14, marginTop: 10, lineHeight: 1.6 }}>{sub}</div>}
  </div>
);

const BigBtn = ({ children, color, onClick, icon: Icon, disabled }) => (
  <motion.button whileTap={{ scale: 0.97 }}
    onClick={onClick} disabled={disabled}
    style={{
      background: `${color}14`, border: `1.5px solid ${color}44`, borderRadius: 16,
      padding: '17px 22px', color, fontWeight: 700, fontSize: 16,
      cursor: disabled ? 'not-allowed' : 'pointer',
      display: 'flex', alignItems: 'center', gap: 14, fontFamily: 'inherit',
      minHeight: 58, textAlign: 'left', width: '100%', opacity: disabled ? 0.5 : 1,
    }}>
    {Icon && <Icon size={22} />}
    {children}
  </motion.button>
);

/* ═══════════════════════════════════════════════════════════
   DEVICE TOGGLE CARD  —  with inline editor + cutoff flash
═══════════════════════════════════════════════════════════ */
function DeviceCard({ device, isOn, onToggle, sessionCost, deviceKwh, usagePct, nearCutoff, onUpdate, onReset }) {
  const { Icon } = device;
  const sp = { type: 'spring', stiffness: 500, damping: 30 };

  const [editing, setEditing] = useState(false);
  const defDev = DEFAULT_DEVICES.find(d => d.id === device.id) || {};

  // Local draft state for edit form
  const [draft, setDraft] = useState({ name: device.name, hint: device.hint, watts: device.watts, maxUsageMinutes: device.maxUsageMinutes ?? '' });

  // Sync draft when device prop changes (e.g. after reset)
  useEffect(() => {
    if (!editing) setDraft({ name: device.name, hint: device.hint, watts: device.watts, maxUsageMinutes: device.maxUsageMinutes ?? '' });
  }, [device, editing]);

  const isCustomised = JSON.stringify({ name: device.name, hint: device.hint, watts: device.watts, maxUsageMinutes: device.maxUsageMinutes }) !==
    JSON.stringify({ name: defDev.name, hint: defDev.hint, watts: defDev.watts, maxUsageMinutes: defDev.maxUsageMinutes });

  const saveEdit = (e) => {
    e.stopPropagation();
    const w = Math.max(1, +draft.watts || device.watts);
    onUpdate(device.id, {
      name: draft.name.trim() || device.name,
      hint: draft.hint.trim(),
      watts: w,
      maxUsageMinutes: draft.maxUsageMinutes === '' ? null : Math.max(1, +draft.maxUsageMinutes),
    });
    setEditing(false);
  };

  const cancelEdit = (e) => { e.stopPropagation(); setEditing(false); setDraft({ name: device.name, hint: device.hint, watts: device.watts, maxUsageMinutes: device.maxUsageMinutes ?? '' }); };
  const openEdit = (e) => { e.stopPropagation(); setEditing(v => !v); };
  const doReset = (e) => { e.stopPropagation(); onReset(device.id); setEditing(false); };

  const flashAnim = nearCutoff && isOn
    ? { boxShadow: [`0 0 0px ${C.red}00`, `0 0 28px ${C.red}88`, `0 0 0px ${C.red}00`] }
    : {};

  const inpStyle = {
    background: '#0d0d16', border: `1px solid ${C.blue}33`, borderRadius: 8,
    padding: '7px 10px', color: '#fff', fontSize: 13, outline: 'none',
    width: '100%', boxSizing: 'border-box', fontFamily: 'inherit',
  };

  return (
    <motion.div layout animate={{
      opacity: isOn ? 1 : 0.5,
      borderColor: nearCutoff && isOn ? C.red + '88' : isOn ? C.green + '55' : editing ? C.blue + '66' : '#ffffff0c',
      ...flashAnim,
    }}
      transition={nearCutoff && isOn ? { duration: 0.8, repeat: Infinity } : sp}
      style={{
        background: C.card, border: '1.5px solid', borderRadius: 20,
        padding: '18px 16px', position: 'relative', overflow: 'hidden',
        display: 'flex', flexDirection: 'column', gap: 12,
      }}>

      {isOn && !editing && (
        <motion.div animate={{ opacity: [0.03, nearCutoff ? 0.15 : 0.08, 0.03] }} transition={{ repeat: Infinity, duration: nearCutoff ? 1 : 2.5 }}
          style={{ position: 'absolute', inset: 0, background: `radial-gradient(circle, ${nearCutoff ? C.red : C.green}66, transparent)`, pointerEvents: 'none' }} />
      )}

      {/* TOP ROW: icon + toggle + edit btn */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
        onClick={() => !editing && onToggle(device.id)}
        role={editing ? undefined : 'button'}
        tabIndex={editing ? -1 : 0}
        onKeyDown={e => !editing && e.key === 'Enter' && onToggle(device.id)}>
        <div style={{ width: 46, height: 46, borderRadius: 14, background: isOn ? (nearCutoff ? `${C.red}18` : `${C.green}18`) : `${C.muted}12`, display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: editing ? 'default' : 'pointer' }}>
          <Icon size={22} color={isOn ? (nearCutoff ? C.red : C.green) : C.muted} />
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {/* Edit pencil */}
          <motion.button whileTap={{ scale: 0.88 }} onClick={openEdit}
            title={editing ? 'Close editor' : 'Edit device'}
            style={{ background: editing ? `${C.blue}22` : `${C.muted}14`, border: `1px solid ${editing ? C.blue + '55' : '#ffffff0c'}`, borderRadius: 9, padding: '6px 8px', cursor: 'pointer', color: editing ? C.blue : C.muted, display: 'flex' }}>
            {editing ? <X size={14} /> : <Pencil size={14} />}
          </motion.button>
          {/* Toggle switch */}
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4 }}
            onClick={e => { e.stopPropagation(); if (!editing) onToggle(device.id); }}>
            <motion.div style={{ width: 54, height: 28, borderRadius: 14, background: isOn ? (nearCutoff ? C.red : C.green) : `${C.muted}44`, position: 'relative', cursor: editing ? 'default' : 'pointer' }}>
              <motion.div animate={{ x: isOn ? 28 : 3 }} transition={sp}
                style={{ position: 'absolute', top: 4, width: 20, height: 20, borderRadius: '50%', background: '#fff' }} />
            </motion.div>
            <span style={{ fontSize: 11, fontWeight: 700, color: isOn ? (nearCutoff ? C.red : C.green) : C.muted }}>{isOn ? 'ON' : 'OFF'}</span>
          </div>
        </div>
      </div>

      {/* NAME + HINT (click to toggle when not editing) */}
      <div onClick={() => !editing && onToggle(device.id)} style={{ cursor: editing ? 'default' : 'pointer' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <div style={{ color: '#fff', fontWeight: 700, fontSize: 15, lineHeight: 1.3 }}>{device.name}</div>
          {isCustomised && <span style={{ fontSize: 10, background: `${C.orange}22`, border: `1px solid ${C.orange}44`, borderRadius: 6, padding: '1px 6px', color: C.orange, fontWeight: 700 }}>edited</span>}
        </div>
        <div style={{ color: C.muted, fontSize: 12, marginTop: 3 }}>{device.hint}</div>
      </div>

      {/* ── INLINE EDIT DRAWER ── */}
      <AnimatePresence initial={false}>
        {editing && (
          <motion.div key="edit-drawer"
            initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.22 }}
            style={{ overflow: 'hidden' }}
            onClick={e => e.stopPropagation()}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 4 }}>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <div>
                  <div style={{ color: C.muted, fontSize: 11, marginBottom: 4 }}>Name</div>
                  <input value={draft.name} onChange={e => setDraft(p => ({ ...p, name: e.target.value }))}
                    style={inpStyle} placeholder="Device name" />
                </div>
                <div>
                  <div style={{ color: C.muted, fontSize: 11, marginBottom: 4 }}>Watts (W)</div>
                  <input type="number" min="1" value={draft.watts} onChange={e => setDraft(p => ({ ...p, watts: e.target.value }))}
                    style={inpStyle} placeholder="e.g. 1500" />
                </div>
              </div>

              <div>
                <div style={{ color: C.muted, fontSize: 11, marginBottom: 4 }}>Description / Hint</div>
                <input value={draft.hint} onChange={e => setDraft(p => ({ ...p, hint: e.target.value }))}
                  style={inpStyle} placeholder="Short description" />
              </div>

              <div>
                <div style={{ color: C.muted, fontSize: 11, marginBottom: 4 }}>Max Usage (minutes) — blank = no limit</div>
                <input type="number" min="1" value={draft.maxUsageMinutes}
                  onChange={e => setDraft(p => ({ ...p, maxUsageMinutes: e.target.value }))}
                  style={inpStyle} placeholder="e.g. 60" />
              </div>

              {/* Derived preview */}
              <div style={{ background: `${C.blue}0a`, border: `1px solid ${C.blue}22`, borderRadius: 8, padding: '7px 10px', fontSize: 12, color: C.muted }}>
                ₹{rphFromWatts(+draft.watts || device.watts).toFixed(2)}/hr · {+draft.watts || device.watts}W
                {(+draft.maxUsageMinutes > 0) ? ` · limit ${draft.maxUsageMinutes} min` : ' · no limit'}
              </div>

              {/* Action buttons */}
              <div style={{ display: 'flex', gap: 6 }}>
                <motion.button whileTap={{ scale: 0.95 }} onClick={saveEdit}
                  style={{ flex: 1, background: `${C.green}18`, border: `1.5px solid ${C.green}44`, borderRadius: 9, padding: '8px', color: C.green, fontWeight: 700, fontSize: 13, cursor: 'pointer', fontFamily: 'inherit', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 5 }}>
                  <Check size={13} /> Save
                </motion.button>
                <motion.button whileTap={{ scale: 0.95 }} onClick={cancelEdit}
                  style={{ flex: 1, background: `${C.muted}12`, border: `1px solid #ffffff0c`, borderRadius: 9, padding: '8px', color: C.muted, fontWeight: 600, fontSize: 13, cursor: 'pointer', fontFamily: 'inherit' }}>
                  Cancel
                </motion.button>
                {isCustomised && (
                  <motion.button whileTap={{ scale: 0.95 }} onClick={doReset}
                    title="Reset to default"
                    style={{ background: `${C.orange}14`, border: `1px solid ${C.orange}33`, borderRadius: 9, padding: '8px 10px', color: C.orange, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                    <RotateCcw size={13} />
                  </motion.button>
                )}
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Usage bar */}
      {isOn && device.maxUsageMinutes && usagePct != null && (
        <div onClick={() => !editing && onToggle(device.id)} style={{ cursor: editing ? 'default' : 'pointer' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
            <span style={{ fontSize: 11, color: nearCutoff ? C.red : C.muted }}>{nearCutoff ? '⚠️ Near limit' : 'Usage limit'}</span>
            <span style={{ fontSize: 11, color: nearCutoff ? C.red : C.muted, fontWeight: 700 }}>{Math.round(usagePct)}%</span>
          </div>
          <div style={{ height: 4, background: `${C.muted}1A`, borderRadius: 2, overflow: 'hidden' }}>
            <motion.div animate={{ width: `${Math.min(100, usagePct)}%` }}
              style={{ height: '100%', background: usagePct >= 90 ? C.red : usagePct >= 70 ? C.orange : C.green, borderRadius: 2 }} />
          </div>
        </div>
      )}

      {/* Bottom row: rate + session cost */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end' }}
        onClick={() => !editing && onToggle(device.id)}
        style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', cursor: editing ? 'default' : 'pointer' }}>
        <div>
          <div style={{ color: C.blue, fontSize: 15, fontWeight: 800 }}>₹{device.rph.toFixed(2)}<span style={{ fontSize: 11, color: C.muted, fontWeight: 400 }}>/hr</span></div>
          <div style={{ color: C.muted, fontSize: 12 }}>{device.watts}W</div>
        </div>
        <div style={{ textAlign: 'right' }}>
          {isOn && sessionCost != null && (
            <div>
              <div style={{ color: C.green, fontSize: 13, fontWeight: 700 }}>₹{sessionCost.toFixed(3)}</div>
              <div style={{ color: C.muted, fontSize: 11 }}>this session</div>
            </div>
          )}
          {isOn && deviceKwh != null && deviceKwh > 0 && (
            <div style={{ color: C.yellow, fontSize: 11, fontWeight: 600, marginTop: 2 }}>{deviceKwh.toFixed(3)} kWh</div>
          )}
        </div>
      </div>
    </motion.div>
  );
}

/* ═══════════════════════════════════════════════════════════
   TARIFF BAND DISPLAY
═══════════════════════════════════════════════════════════ */
function TariffBand({ units }) {
  const slab = units <= 100 ? 1 : units <= 200 ? 2 : 3;
  const toNext = slab === 1 ? 100 - units : slab === 2 ? 200 - units : 0;
  const bands = [
    { label: 'Band 1', range: 'First 100 units', rate: '₹3.50/unit', color: C.green, pct: Math.min(100, units / 100 * 100) },
    { label: 'Band 2', range: '101–200 units', rate: '₹7.00/unit', color: C.blue, pct: units > 100 ? Math.min(100, (units - 100) / 100 * 100) : 0 },
    { label: 'Band 3', range: 'Above 200 units', rate: '₹10.00/unit', color: C.orange, pct: units > 200 ? Math.min(100, (units - 200) / 100 * 100) : 0 },
  ];
  return (
    <Card>
      <div style={{ marginBottom: 16 }}>
        <div style={{ color: '#fff', fontWeight: 800, fontSize: 20 }}>⚡ Your Rate Band</div>
        <div style={{ color: C.muted, fontSize: 14, marginTop: 6, lineHeight: 1.7 }}>
          TNEB charges more as you use more units. You are currently in <span style={{ color: C.blue, fontWeight: 700 }}>Band {slab}</span>.
        </div>
      </div>
      <div style={{ color: C.blue, fontSize: 26, fontWeight: 900, marginBottom: 20 }}>{units} units used this month</div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        {bands.map((b, i) => (
          <div key={i}>
            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8 }}>
              <div>
                <span style={{ color: slab === i + 1 ? b.color : C.muted, fontWeight: slab === i + 1 ? 700 : 400, fontSize: 15 }}>{b.label}</span>
                <span style={{ color: C.muted, fontSize: 13, marginLeft: 10 }}>{b.range}</span>
              </div>
              <span style={{ color: slab === i + 1 ? b.color : C.muted, fontWeight: slab === i + 1 ? 700 : 400, fontSize: 14 }}>{b.rate}</span>
            </div>
            <div style={{ height: 11, background: `${C.muted}1A`, borderRadius: 6, overflow: 'hidden' }}>
              <motion.div initial={{ width: 0 }} animate={{ width: `${b.pct}%` }} transition={{ duration: 1 }}
                style={{ height: '100%', background: slab === i + 1 ? b.color : `${C.muted}44`, borderRadius: 6 }} />
            </div>
            {slab === i + 1 && <div style={{ color: b.color, fontSize: 12, marginTop: 4, fontWeight: 600 }}>← You are here</div>}
          </div>
        ))}
      </div>

      {toNext > 0 && (
        <div style={{ marginTop: 18, background: `${C.orange}0f`, border: `1px solid ${C.orange}33`, borderRadius: 14, padding: '14px 18px' }}>
          <div style={{ color: C.orange, fontWeight: 700, fontSize: 15 }}>⚠️ Only {toNext} units left in Band {slab}</div>
          <div style={{ color: C.muted, fontSize: 14, marginTop: 6, lineHeight: 1.6 }}>
            After {toNext} more units, each unit costs ₹{slab === 1 ? '3.50' : '3.00'} more. Try to reduce usage.
          </div>
        </div>
      )}
    </Card>
  );
}

/* ═══════════════════════════════════════════════════════════
   BILL ENTRY FORM
═══════════════════════════════════════════════════════════ */
function BillEntry({ addToast }) {
  const [units, setUnits] = usePersistence('bsa_bill_units', '');
  const [amount, setAmount] = usePersistence('bsa_bill_amount', '');
  const [month, setMonth] = usePersistence('bsa_bill_month', '');
  const [saved, setSaved] = useState(false);
  const inp = {
    background: C.mid, border: `1.5px solid ${C.blue}33`, borderRadius: 12,
    padding: '14px 16px', color: '#fff', fontSize: 16, outline: 'none',
    width: '100%', boxSizing: 'border-box', fontFamily: 'inherit',
    transition: 'border-color 0.2s',
  };
  const submit = () => {
    if (!units || !amount) { addToast('⚠️', 'Please fill in the number of units and total amount first.'); return; }
    setSaved(true);
    addToast('✅', `Bill saved! You used ${units} units and paid ₹${amount}. Daily average: ₹${(+amount / 30).toFixed(0)}.`);
    setTimeout(() => setSaved(false), 3500);
  };
  return (
    <Card accent={C.blue}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 8 }}>
        <Camera size={22} color={C.blue} />
        <span style={{ color: '#fff', fontWeight: 800, fontSize: 20 }}>Enter Your Last Bill</span>
        {units && amount && <Pill color={C.green}>✓ Saved</Pill>}
      </div>
      <div style={{ color: C.muted, fontSize: 14, marginBottom: 22, lineHeight: 1.7 }}>
        Look at your printed TNEB bill and type the numbers below. No smart meter needed — works for every Chennai home.
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 18, marginBottom: 22 }}>
        {[
          ['How many units did you use?', 'e.g.  165', units, setUnits, 'number', 'uin'],
          ['Total bill amount (₹)', 'e.g.  1840', amount, setAmount, 'number', 'ain'],
        ].map(([lbl, ph, val, set, type, id]) => (
          <div key={id}>
            <label htmlFor={id} style={{ color: '#fff', fontSize: 15, fontWeight: 600, display: 'block', marginBottom: 8 }}>{lbl}</label>
            <input id={id} type={type} placeholder={ph} value={val}
              onChange={e => set(e.target.value)} style={inp} aria-label={lbl} />
          </div>
        ))}
        <div>
          <label htmlFor="mo-in" style={{ color: '#fff', fontSize: 15, fontWeight: 600, display: 'block', marginBottom: 8 }}>Which month is this bill for?</label>
          <input id="mo-in" type="month" value={month} onChange={e => setMonth(e.target.value)} style={inp} aria-label="Billing month" />
        </div>
      </div>

      <motion.button whileTap={{ scale: 0.97 }} onClick={submit}
        style={{
          width: '100%', background: `linear-gradient(135deg, ${C.blue}cc, ${C.green}99)`,
          border: 'none', borderRadius: 14, padding: '16px', color: '#000',
          fontWeight: 800, fontSize: 16, cursor: 'pointer', fontFamily: 'inherit',
          display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 10, minHeight: 54,
        }}>
        {saved ? <><CheckCircle size={20} /> Saved to your profile!</> : <><Zap size={20} /> Save My Bill Details</>}
      </motion.button>
    </Card>
  );
}

/* ═══════════════════════════════════════════════════════════
   MODULE 1 — LIVE METER
   Features: Auto Cutoff + Live kWh Display
═══════════════════════════════════════════════════════════ */
function Module1({ addToast }) {
  const { devices, updateDevice, resetDevice } = useDevices();
  const [active, setActive] = usePersistence('bsa_devices', ['ac', 'fan', 'fridge']);
  const { counter, rph } = useLiveCounter(active, devices);
  const [devSessionCost, setDevSessionCost] = useState({});
  const [pulse, setPulse] = useState(null);
  const prevActive = useRef(active);
  const [units] = usePersistence('bsa_bill_units', '165');
  const [amount] = usePersistence('bsa_bill_amount', '1840');

  /* ── Usage timer state (ms each device has been ON this session) ── */
  const [devUsageMs, setDevUsageMs] = usePersistence('bsa_usage_ms', {});
  // startTime per device (epoch ms) — stored in ref, not state (no persist needed across reload for start times)
  const startTimesRef = useRef({});

  // Extended limits (after user clicks "Continue Using")
  const [extendedLimits, setExtendedLimits] = useState({});

  // Tracks which devices already got the 90% warning toast shown
  const warnedRef = useRef(new Set());
  // Tracks active cutoff toast IDs so we can dismiss on manual toggle
  const cutoffToastsRef = useRef({});

  /* ── Initialise startTimes for devices that are already ON ── */
  useEffect(() => {
    active.forEach(id => {
      if (!startTimesRef.current[id]) {
        startTimesRef.current[id] = Date.now();
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ── On device toggle, set/clear startTime ── */
  const toggle = useCallback(id => {
    setActive(prev => {
      const isOn = prev.includes(id);
      if (isOn) {
        // turning OFF — accumulate usage
        const elapsed = startTimesRef.current[id]
          ? Date.now() - startTimesRef.current[id]
          : 0;
        delete startTimesRef.current[id];
        setDevUsageMs(p => ({ ...p, [id]: (p[id] || 0) + elapsed }));
        warnedRef.current.delete(id);
        return prev.filter(x => x !== id);
      } else {
        // turning ON — set startTime
        startTimesRef.current[id] = Date.now();
        // reset usage if starting fresh
        return [...prev, id];
      }
    });
    setDevSessionCost(p => { const n = { ...p }; delete n[id]; return n; });
  }, [setActive, setDevUsageMs]);

  /* ── Ticker: update session cost + check cutoff every 1s ── */
  useEffect(() => {
    const iv = setInterval(() => {
      setDevSessionCost(prev => {
        const n = { ...prev };
        active.forEach(id => {
          const d = devices.find(d => d.id === id);
          if (d) n[id] = (n[id] || 0) + (d.rph / 3_600_000) * 1000;
        });
        return n;
      });

      active.forEach(id => {
        const device = devices.find(d => d.id === id);
        if (!device || !device.maxUsageMinutes) return;

        const startT = startTimesRef.current[id] || Date.now();
        const currentMs = (devUsageMs[id] || 0) + (Date.now() - startT);
        const maxMs = (extendedLimits[id] || device.maxUsageMinutes) * 60_000;
        const pct = (currentMs / maxMs) * 100;

        if (pct >= 90 && pct < 100 && !warnedRef.current.has(id)) {
          warnedRef.current.add(id);
          const remainSec = Math.round((maxMs - currentMs) / 1000);
          addToast('⚠️', `${device.name} nearing limit. Auto cutoff in ~${remainSec}s.`, 10000, {
            onContinue: () => {
              const extension = device.maxUsageMinutes * 0.2;
              setExtendedLimits(prev => ({ ...prev, [id]: (prev[id] || device.maxUsageMinutes) + extension }));
              warnedRef.current.delete(id);
              addToast('✅', `${device.name} usage extended by ${Math.round(extension)} minutes.`);
            },
          });
        }

        if (pct >= 100) {
          delete startTimesRef.current[id];
          setDevUsageMs(p => ({ ...p, [id]: 0 }));
          setExtendedLimits(p => { const n = { ...p }; delete n[id]; return n; });
          warnedRef.current.delete(id);
          setActive(prev => prev.filter(x => x !== id));
          setDevSessionCost(p => { const n = { ...p }; delete n[id]; return n; });
          addToast('⛔', `${device.name} turned off to prevent overuse.`, 8000);
        }
      });
    }, 1000);
    return () => clearInterval(iv);
  }, [active, devices, devUsageMs, extendedLimits, addToast, setActive, setDevUsageMs]);

  /* ── Per-device session cost accumulator at 100ms ── */
  useEffect(() => {
    const iv = setInterval(() => {
      setDevSessionCost(prev => {
        const n = { ...prev };
        active.forEach(id => {
          const d = devices.find(d => d.id === id);
          if (d) n[id] = (n[id] || 0) + (d.rph / 3_600_000) * 100;
        });
        return n;
      });
    }, 100);
    return () => clearInterval(iv);
  }, [active, devices]);

  /* ── Pulse animation on device count change ── */
  useEffect(() => {
    if (active.length > prevActive.current.length) setPulse('red');
    else if (active.length < prevActive.current.length) setPulse('green');
    const t = setTimeout(() => setPulse(null), 700);
    prevActive.current = active;
    return () => clearTimeout(t);
  }, [active]);

  // peak hour warning
  useEffect(() => {
    const h = new Date().getHours();
    const isPeak = (h >= 7 && h <= 9) || (h >= 18 && h <= 21);
    if (isPeak) {
      const t = setTimeout(() => addToast('⚠️', `Peak hour alert! Right now electricity costs more. Try turning off the AC for 30 minutes.`), 5000);
      return () => clearTimeout(t);
    }
  }, []);

  /* ── Derived values ── */
  const now = new Date();
  const dom = now.getDate();
  const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const monthlyUnits = +(units) || 165;
  const monthlyBill = +(amount) || calcBill(monthlyUnits);
  const projectedBill = (counter / dom) * daysInMonth + monthlyBill * 0.6;
  const budget = 1800;
  const projColor = projectedBill > budget * 1.1 ? C.red : projectedBill > budget ? C.orange : C.green;

  /* ── kWh calculations ── */
  // Total kWh consumed today (from live counter — counter is in ₹, convert back to kWh)
  // counter = sum of (watts * time_hours / 1000 * rate_per_kwh)? No —
  // rph = watts/1000 * 8.33 (approx rate). So kWh = counter / avg_rate_per_kwh
  // Better: track kWh directly same way as cost
  const [totalKwh, setTotalKwh] = useState(() => {
    try {
      const raw = localStorage.getItem('bsa_kwh');
      if (!raw) return 0;
      const { value, ts, devices } = JSON.parse(raw);
      const elapsedMs = Date.now() - ts;
      const awayKwh = (devices || []).reduce((s, id) => {
        const d = DEVICES.find(d => d.id === id);
        return s + (d ? (d.watts / 1000) / 3_600_000 * Math.min(elapsedMs, 86_400_000) : 0);
      }, 0);
      return value + awayKwh;
    } catch { return 0; }
  });

  const totalKwhRef = useRef(totalKwh);
  totalKwhRef.current = totalKwh;

  // tick kWh every 1s
  useEffect(() => {
    const iv = setInterval(() => {
      const kwhPerMs = active.reduce((s, id) => {
        const d = devices.find(d => d.id === id);
        return s + (d ? (d.watts / 1000) / 3_600_000 : 0);
      }, 0);
      setTotalKwh(k => k + kwhPerMs * 1000);
    }, 1000);
    return () => clearInterval(iv);
  }, [active, devices]);

  // persist kWh every 5s
  useEffect(() => {
    const iv = setInterval(() => {
      try {
        localStorage.setItem('bsa_kwh', JSON.stringify({
          value: totalKwhRef.current, ts: Date.now(), devices: active,
        }));
      } catch { }
    }, 5000);
    return () => clearInterval(iv);
  }, [active]);

  // per-device kWh
  const deviceKwhMap = useMemo(() => {
    const map = {};
    active.forEach(id => {
      const d = devices.find(d => d.id === id);
      if (d) map[id] = (devSessionCost[id] || 0) / (d.rph || 1) * (d.watts || 0) / 1000;
    });
    return map;
  }, [active, devices, devSessionCost]);

  // Monthly kWh projection
  const monthlyKwhProjection = useMemo(() => {
    const dailyKwh = totalKwh; // today so far
    return Math.round((dailyKwh / Math.max(1, dom)) * daysInMonth + monthlyUnits * 0.3);
  }, [totalKwh, dom, daysInMonth, monthlyUnits]);

  /* ── Usage percentage per device ── */
  const usagePctMap = useMemo(() => {
    const map = {};
    active.forEach(id => {
      const device = devices.find(d => d.id === id);
      if (!device || !device.maxUsageMinutes) return;
      const startT = startTimesRef.current[id] || Date.now();
      const currentMs = (devUsageMs[id] || 0) + (Date.now() - startT);
      const maxMs = (extendedLimits[id] || device.maxUsageMinutes) * 60_000;
      map[id] = (currentMs / maxMs) * 100;
    });
    return map;
  }, [active, devices, devUsageMs, extendedLimits]);

  const nearCutoffSet = useMemo(() => {
    const s = new Set();
    Object.entries(usagePctMap).forEach(([id, pct]) => { if (pct >= 90) s.add(id); });
    return s;
  }, [usagePctMap]);

  const ecoMode = () => {
    const toOff = active.filter(id => ['ac', 'heater', 'ev'].includes(id));
    setActive(p => p.filter(id => !['ac', 'heater', 'ev'].includes(id)));
    toOff.forEach(id => {
      const elapsed = startTimesRef.current[id] ? Date.now() - startTimesRef.current[id] : 0;
      delete startTimesRef.current[id];
      setDevUsageMs(p => ({ ...p, [id]: (p[id] || 0) + elapsed }));
      setDevSessionCost(p => { const n = { ...p }; delete n[id]; return n; });
    });
    addToast('🌿', `Eco Mode ON! Turned off ${toOff.length} high-power devices. Saving ₹${(toOff.reduce((s, id) => { const d = devices.find(d => d.id === id); return s + (d?.rph ?? 0); }, 0)).toFixed(2)}/hr.`);
  };

  const allOff = () => {
    active.forEach(id => {
      const elapsed = startTimesRef.current[id] ? Date.now() - startTimesRef.current[id] : 0;
      delete startTimesRef.current[id];
      setDevUsageMs(p => ({ ...p, [id]: (p[id] || 0) + elapsed }));
    });
    setActive([]);
    setDevSessionCost({});
    addToast('🔌', 'All devices turned off! The meter has slowed to nearly zero.');
  };

  const saveReading = () => {
    const snap = { ts: new Date().toISOString(), counter: counter.toFixed(2), active, rph: rph.toFixed(2) };
    const prev = JSON.parse(localStorage.getItem('bsa_snaps') || '[]');
    localStorage.setItem('bsa_snaps', JSON.stringify([snap, ...prev].slice(0, 50)));
    addToast('💾', `Reading saved: ₹${counter.toFixed(2)} at ${new Date().toLocaleTimeString('en-IN')}`);
  };

  const fmt = v => v.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const glowC = pulse === 'red' ? C.red : pulse === 'green' ? C.green : C.blue;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 28 }}>

      {/* HERO COUNTER */}
      <div style={{ textAlign: 'center', padding: '12px 0 4px' }}>
        <div style={{ color: C.muted, fontSize: 13, fontWeight: 600, letterSpacing: 1, textTransform: 'uppercase', marginBottom: 10 }}>
          Electricity Spent — Right Now
        </div>
        <motion.div
          animate={{ textShadow: pulse ? [`0 0 0px ${glowC}00`, `0 0 40px ${glowC}88`, `0 0 0px ${glowC}00`] : undefined }}
          transition={{ duration: 0.7 }}
          style={{
            fontSize: 'clamp(60px, 13vw, 96px)', fontWeight: 900, letterSpacing: '-2px',
            background: `linear-gradient(135deg, ${C.blue}, ${C.green})`,
            WebkitBackgroundClip: 'text', WebkitTextFillColor: 'transparent',
            lineHeight: 1, paddingBottom: 6,
          }}>
          ₹{fmt(counter)}
        </motion.div>
        <div style={{ color: C.muted, fontSize: 15, marginTop: 8 }}>
          Running at <strong style={{ color: rph > 20 ? C.red : rph > 10 ? C.orange : C.green }}>₹{rph.toFixed(2)}/hr</strong>
          {rph > 0 && <span> — <span style={{ color: C.muted }}>that's ₹{(rph / 60).toFixed(2)} every minute</span></span>}
        </div>

        {/* kWh live display below counter */}
        <div style={{ display: 'flex', justifyContent: 'center', gap: 20, marginTop: 12, flexWrap: 'wrap' }}>
          <div style={{
            background: `${C.yellow}14`, border: `1px solid ${C.yellow}33`,
            borderRadius: 12, padding: '8px 18px', display: 'flex', alignItems: 'center', gap: 8,
          }}>
            <span style={{ fontSize: 16 }}>⚡</span>
            <div>
              <div style={{ color: C.yellow, fontWeight: 800, fontSize: 16 }}>{totalKwh.toFixed(3)} kWh</div>
              <div style={{ color: C.muted, fontSize: 11 }}>Today</div>
            </div>
          </div>
          <div style={{
            background: `${C.blue}10`, border: `1px solid ${C.blue}28`,
            borderRadius: 12, padding: '8px 18px', display: 'flex', alignItems: 'center', gap: 8,
          }}>
            <span style={{ fontSize: 16 }}>📅</span>
            <div>
              <div style={{ color: C.blue, fontWeight: 800, fontSize: 16 }}>≈ {monthlyKwhProjection} units/month</div>
              <div style={{ color: C.muted, fontSize: 11 }}>Projected</div>
            </div>
          </div>
        </div>
      </div>

      {/* STAT GRID */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14 }}>
        <StatBox label="Spent Today" value={`₹${fmt(counter)}`} sub="Since the meter started" color={C.blue} />
        <StatBox label="Monthly Projection" value={`₹${Math.round(projectedBill).toLocaleString('en-IN')}`} sub={projectedBill > budget ? `⚠️ Over ₹${budget.toLocaleString('en-IN')} budget` : `✓ Within budget`} color={projColor} />
        <StatBox
          label="Units Consumed Today"
          value={`${totalKwh.toFixed(2)} kWh`}
          sub={`≈ ${monthlyKwhProjection} units/month projected`}
          color={C.yellow}
        />
        <StatBox label="Speed" value={`₹${rph.toFixed(2)}/hr`} sub={active.length === 0 ? 'Meter is nearly idle' : 'Meter is running'} color={C.muted} />
      </div>

      {/* INSIGHT BANNER */}
      <div style={{ background: `${C.orange}0e`, border: `1px solid ${C.orange}28`, borderRadius: 20, padding: '22px 24px', display: 'flex', alignItems: 'flex-start', gap: 18 }}>
        <span style={{ fontSize: 36, lineHeight: 1, flexShrink: 0 }}>⚡</span>
        <div>
          <div style={{ color: '#fff', fontWeight: 800, fontSize: 18, lineHeight: 1.5, marginBottom: 8 }}>
            AC at 18°C instead of 24°C = <span style={{ color: C.orange }}>₹180 extra per month</span>
          </div>
          <div style={{ color: C.muted, fontSize: 15, lineHeight: 1.8 }}>
            The best AC temperature is <strong style={{ color: '#fff' }}>24°C</strong>. Every degree lower adds ₹30 to your monthly bill. You will still feel cool at 24°C.
          </div>
        </div>
      </div>

      {/* DEVICE PANEL */}
      <div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 20 }}>
          <Heading
            children="Your Home Devices"
            sub={`Tap to toggle ON/OFF. Click ✏️ to edit wattage or limits. Currently ${active.length} of ${devices.length} ON.`}
          />
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))', gap: 14 }}>
          {devices.map(d => (
            <DeviceCard
              key={d.id}
              device={d}
              isOn={active.includes(d.id)}
              onToggle={toggle}
              sessionCost={devSessionCost[d.id]}
              deviceKwh={deviceKwhMap[d.id]}
              usagePct={usagePctMap[d.id]}
              nearCutoff={nearCutoffSet.has(d.id)}
              onUpdate={updateDevice}
              onReset={resetDevice}
            />
          ))}
        </div>
      </div>

      {/* QUICK ACTIONS */}
      <div>
        <Heading children="Quick Actions" sub="One tap to save money right now" />
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <BigBtn color={C.red} icon={Power} onClick={allOff}>
            <div>
              <div>Turn Everything OFF</div>
              <div style={{ fontSize: 13, fontWeight: 400, color: C.muted, marginTop: 3 }}>Stops all {active.length} active devices</div>
            </div>
          </BigBtn>
          <BigBtn color={C.green} icon={Leaf} onClick={ecoMode}>
            <div>
              <div>Eco Mode — Save Money</div>
              <div style={{ fontSize: 13, fontWeight: 400, color: C.muted, marginTop: 3 }}>Turns off AC, Water Heater & EV Charger</div>
            </div>
          </BigBtn>
          <BigBtn color={C.blue} icon={Save} onClick={saveReading}>
            <div>
              <div>Save This Reading</div>
              <div style={{ fontSize: 13, fontWeight: 400, color: C.muted, marginTop: 3 }}>Records current ₹{counter.toFixed(2)} to your history</div>
            </div>
          </BigBtn>
        </div>
      </div>

      {/* TARIFF BAND */}
      <TariffBand units={monthlyUnits} />

      {/* BILL ENTRY */}
      <BillEntry addToast={addToast} />
    </div>
  );
}

/* ═══════════════════════════════════════════════════════════
   MODULE 2 — COST PREDICTOR
═══════════════════════════════════════════════════════════ */
function genHour(acHrs, tempC) {
  return Array.from({ length: 24 }, (_, h) => {
    const peak = (h >= 7 && h <= 9) || (h >= 18 && h <= 21);
    const base = peak ? 14 : 5;
    const cur = base + Math.sin(h / 4) * 1.8 + 2;
    const save = (acHrs * 0.9) + (tempC * 180 / 24) + (peak ? 3 : 0.5);
    return { hour: `${h < 10 ? '0' : ''}${h}:00`, now: +cur.toFixed(2), opt: +Math.max(0.5, cur - save / 10).toFixed(2) };
  });
}
function genWeek(acHrs, tempC) {
  const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  return days.map((d, i) => {
    const base = 48 + Math.sin(i) * 9;
    const save = acHrs * 3 + tempC * 12 + 6;
    return { day: d, now: +base.toFixed(0), opt: +Math.max(5, base - save).toFixed(0) };
  });
}

function Module2() {
  const [acHrs, setAcHrs] = usePersistence('bsa_p_ac', 2);
  const [tempC, setTempC] = usePersistence('bsa_p_temp', 2);
  const [laundry, setLaundry] = usePersistence('bsa_p_laundry', false);
  const hourData = useMemo(() => genHour(acHrs, tempC), [acHrs, tempC]);
  const weekData = useMemo(() => genWeek(acHrs, tempC), [acHrs, tempC]);
  const monthlySave = useMemo(() => acHrs * 12.5 * 30 * 0.8 + tempC * 30 + (laundry ? 40 : 0), [acHrs, tempC, laundry]);

  const TT = ({ active, payload, label }) => active && payload?.length
    ? <div style={{ background: C.card, border: `1px solid ${C.blue}22`, borderRadius: 12, padding: '12px 16px', fontSize: 14 }}>
      <div style={{ color: C.muted, marginBottom: 6 }}>{label}</div>
      {payload.map(p => <div key={p.name} style={{ color: p.color, fontWeight: 700, marginBottom: 2 }}>{p.name}: ₹{(+p.value).toFixed(2)}</div>)}
      {payload.length === 2 && <div style={{ color: C.green, marginTop: 6, fontWeight: 700 }}>You save: ₹{Math.abs(+payload[0].value - +payload[1].value).toFixed(2)}</div>}
    </div>
    : null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 28 }}>

      {/* Savings hero */}
      <Card accent={C.green}>
        <div style={{ color: C.muted, fontSize: 15, marginBottom: 8 }}>If you follow our suggestions this month:</div>
        <div style={{ color: C.green, fontSize: 56, fontWeight: 900, lineHeight: 1 }}>₹{Math.round(monthlySave).toLocaleString('en-IN')}</div>
        <div style={{ color: C.muted, fontSize: 15, marginTop: 6, marginBottom: 22 }}>saved on your electricity bill</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(175px, 1fr))', gap: 12 }}>
          {[
            { tip: 'Run AC 1 hr less per day', save: Math.round(acHrs * 12.5 * 0.8 * 30), how: 'Switch off AC an hour earlier at night' },
            { tip: `Raise AC temp by ${tempC}°C`, save: Math.round(tempC * 30), how: `Set AC to ${18 + tempC}°C instead of 18°C` },
            { tip: 'Wash during off-peak hours', save: laundry ? 40 : 0, how: 'Run washer between 11AM and 4PM' },
          ].map(({ tip, save, how }) => (
            <div key={tip} style={{ background: `${C.green}0e`, border: `1px solid ${C.green}22`, borderRadius: 16, padding: '16px' }}>
              <div style={{ color: '#fff', fontSize: 14, fontWeight: 700, marginBottom: 4 }}>{tip}</div>
              <div style={{ color: C.green, fontSize: 24, fontWeight: 900, marginBottom: 4 }}>₹{save.toLocaleString('en-IN')}</div>
              <div style={{ color: C.muted, fontSize: 13, lineHeight: 1.6 }}>{how}</div>
            </div>
          ))}
        </div>
      </Card>

      {/* Simulator */}
      <Card>
        <Heading children="What If I Change This?" sub="Move the sliders below. The charts and savings numbers will update instantly." />
        <div style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
          {[
            { lbl: `Reduce AC use by ${acHrs} hour${acHrs !== 1 ? 's' : ''} per day`, min: 0, max: 8, val: acHrs, set: setAcHrs, id: 'sl-ac', unit: 'hr', hint: `You save ₹${(acHrs * 12.5 * 0.8 * 30).toFixed(0)} per month` },
            { lbl: `Set AC ${tempC}°C warmer — to ${18 + tempC}°C instead of 18°C`, min: 0, max: 4, val: tempC, set: setTempC, id: 'sl-tp', unit: '°C', hint: `You save ₹${(tempC * 30).toFixed(0)} per month. 24°C is comfortable and efficient.` },
          ].map(({ lbl, min, max, val, set, id, unit, hint }) => (
            <div key={id}>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 10 }}>
                <label htmlFor={id} style={{ color: '#fff', fontSize: 15, fontWeight: 700, lineHeight: 1.5, flex: 1, paddingRight: 12 }}>{lbl}</label>
                <span style={{ color: C.blue, fontWeight: 900, fontSize: 22, flexShrink: 0 }}>{val}{unit}</span>
              </div>
              <input id={id} type="range" min={min} max={max} value={val} onChange={e => set(+e.target.value)}
                style={{ width: '100%', accentColor: C.blue, cursor: 'pointer', height: 6 }} aria-label={lbl} />
              <div style={{ color: C.green, fontSize: 14, marginTop: 8, fontWeight: 600 }}>💡 {hint}</div>
            </div>
          ))}

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: C.mid, borderRadius: 16, padding: '18px' }}>
            <div>
              <div style={{ color: '#fff', fontSize: 15, fontWeight: 700 }}>Run washing machine during off-peak hours</div>
              <div style={{ color: C.muted, fontSize: 14, marginTop: 4 }}>Use washer between 11AM – 4PM (saves ₹40/month)</div>
            </div>
            <motion.div onClick={() => setLaundry(p => !p)} aria-label="Toggle laundry tip" role="checkbox"
              style={{ width: 58, height: 30, borderRadius: 15, background: laundry ? C.green : `${C.muted}44`, position: 'relative', cursor: 'pointer', flexShrink: 0, marginLeft: 16 }}>
              <motion.div animate={{ x: laundry ? 30 : 3 }} transition={{ type: 'spring', stiffness: 500, damping: 30 }}
                style={{ position: 'absolute', top: 4, width: 22, height: 22, borderRadius: '50%', background: '#fff' }} />
            </motion.div>
          </div>

          <div style={{ background: `${C.blue}0e`, border: `1.5px solid ${C.blue}28`, borderRadius: 16, padding: '18px', textAlign: 'center' }}>
            <div style={{ color: C.muted, fontSize: 15 }}>Do all three for a full year and you keep:</div>
            <div style={{ color: C.blue, fontSize: 34, fontWeight: 900, marginTop: 8 }}>₹{(monthlySave * 12).toLocaleString('en-IN')} per year</div>
            <div style={{ color: C.muted, fontSize: 14, marginTop: 6 }}>That money stays in your pocket!</div>
          </div>
        </div>
      </Card>

      {/* 24-hour chart */}
      <Card>
        <Heading children="Your Bill Through the Day" sub="Orange = current pattern. Green = with our tips. Red zones = expensive peak hours — avoid heavy appliances then." />
        <ResponsiveContainer width="100%" height={240}>
          <LineChart data={hourData} margin={{ top: 5, right: 10, left: -20, bottom: 5 }}>
            <CartesianGrid strokeDasharray="3 3" stroke={`${C.muted}18`} />
            <XAxis dataKey="hour" tick={{ fill: C.muted, fontSize: 11 }} interval={3} />
            <YAxis tick={{ fill: C.muted, fontSize: 11 }} />
            <Tooltip content={<TT />} />
            <ReferenceArea x1="07:00" x2="09:00" fill={`${C.red}18`} label={{ value: 'Expensive!', fill: C.red, fontSize: 11 }} />
            <ReferenceArea x1="18:00" x2="21:00" fill={`${C.red}18`} label={{ value: 'Expensive!', fill: C.red, fontSize: 11 }} />
            <Line type="monotone" dataKey="now" stroke={C.orange} strokeWidth={2.5} dot={false} name="Current" isAnimationActive animationDuration={1000} />
            <Line type="monotone" dataKey="opt" stroke={C.green} strokeWidth={2.5} dot={false} name="With Tips" isAnimationActive animationDuration={1200} />
            <Legend wrapperStyle={{ fontSize: 14, paddingTop: 10 }} />
          </LineChart>
        </ResponsiveContainer>
      </Card>

      {/* Weekly chart */}
      <Card>
        <Heading children="Day-by-Day This Week" sub="Compare what you spend now vs. what you could spend with the tips above." />
        <ResponsiveContainer width="100%" height={220}>
          <BarChart data={weekData} margin={{ top: 10, right: 10, left: -20, bottom: 5 }}>
            <CartesianGrid strokeDasharray="3 3" stroke={`${C.muted}18`} />
            <XAxis dataKey="day" tick={{ fill: C.muted, fontSize: 13 }} />
            <YAxis tick={{ fill: C.muted, fontSize: 11 }} />
            <Tooltip contentStyle={{ background: C.card, border: `1px solid ${C.blue}22`, borderRadius: 12, fontSize: 14 }} />
            <Bar dataKey="now" fill={C.orange} name="Current" radius={[6, 6, 0, 0]} />
            <Bar dataKey="opt" fill={C.green} name="With Tips" radius={[6, 6, 0, 0]} />
            <Legend wrapperStyle={{ fontSize: 14 }} />
          </BarChart>
        </ResponsiveContainer>
      </Card>
    </div>
  );
}

/* ═══════════════════════════════════════════════════════════
   MODULE 3 — LEAKAGE DETECTOR
═══════════════════════════════════════════════════════════ */
const PIE_DATA = [
  { name: 'Cooling (AC)', value: 38, color: C.blue },
  { name: 'Hot Water', value: 22, color: C.orange },
  { name: 'Entertainment', value: 14, color: '#9B59B6' },
  { name: 'Kitchen', value: 12, color: '#F39C12' },
  { name: 'Lighting', value: 8, color: C.green },
  { name: 'Standby Waste', value: 6, color: C.red },
];

const LEAKS = [
  { id: 'old-ac', name: 'Old AC (10+ years)', daily: 18.50, mo: 555, sev: 'CRITICAL', why: 'An old AC uses 40% more power than a 5-star rated one. It is the single biggest cost in your home.', fix: 'Replace with a BEE 5-star inverter AC. Your savings pay for it within 2–3 years.' },
  { id: 'geyser', name: 'Water Heater (Geyser)', daily: 12.00, mo: 360, sev: 'CRITICAL', why: 'Leaving the geyser on all day means it reheats water again and again — even when nobody uses it.', fix: 'Set a timer: heat 30 min before your morning bath. Turn off immediately after.' },
  { id: 'stb', name: 'Set-top Box (Cable)', daily: 3.20, mo: 96, sev: 'HIGH', why: 'Cable set-top boxes draw 15W continuously — even at 2 AM when you are sleeping.', fix: 'Connect to a power strip with a switch. Flip it off before sleeping.' },
  { id: 'tvstby', name: 'Television (Standby)', daily: 2.80, mo: 84, sev: 'HIGH', why: 'Modern TVs draw up to 10W on standby. Over 30 days that is ₹84 for doing nothing.', fix: 'Use the main power off button on the plug, or use a smart power strip.' },
  { id: 'chargers', name: 'Phone Chargers (×3)', daily: 1.40, mo: 42, sev: 'MEDIUM', why: 'Chargers plugged in but not charging still draw power. 3 chargers = 6W continuous.', fix: 'Unplug all chargers once phones are charged. Build this as a nightly habit.' },
  { id: 'router', name: 'Wi-Fi Router (24×7)', daily: 1.10, mo: 33, sev: 'MEDIUM', why: 'Your router runs all night when nobody uses the internet — 6–7 hours of wasted electricity.', fix: 'Schedule auto-restart from 11PM to 6AM in your router settings.' },
];
const sevColor = { CRITICAL: C.red, HIGH: C.orange, MEDIUM: C.yellow };
const sevLabel = { CRITICAL: 'Very High Cost', HIGH: 'High Cost', MEDIUM: 'Medium Cost' };

function Module3({ addToast }) {
  const [expanded, setExpanded] = usePersistence('bsa_leak_expanded', null);
  const [fixed, setFixed] = usePersistence('bsa_fixed', []);
  const [selected, setSelected] = useState(null);

  const markFixed = (id, leak) => {
    if (fixed.includes(id)) { setFixed(p => p.filter(x => x !== id)); return; }
    setFixed(p => [...p, id]);
    addToast('✅', `Great action! Fixing "${leak.name}" will save you ₹${leak.mo} per month — ₹${leak.mo * 12} per year!`);
  };

  const totalWaste = LEAKS.reduce((s, l) => s + l.mo, 0);
  const savedSoFar = LEAKS.filter(l => fixed.includes(l.id)).reduce((s, l) => s + l.mo, 0);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 28 }}>

      {/* Phantom load hero */}
      <Card accent={C.red}>
        <div style={{ color: '#fff', fontWeight: 800, fontSize: 20, marginBottom: 10 }}>
          💀 Money Wasted While You Sleep
        </div>
        <div style={{ color: C.red, fontSize: 44, fontWeight: 900, marginBottom: 10 }}>₹{totalWaste}/month</div>
        <div style={{ color: C.muted, fontSize: 15, lineHeight: 1.8, marginBottom: 18 }}>
          These devices keep using electricity even when nobody is using them. This is called <strong style={{ color: '#fff' }}>"Phantom Load"</strong>. You are paying for electricity you never use.
        </div>
        {savedSoFar > 0 && (
          <div style={{ background: `${C.green}0e`, border: `1px solid ${C.green}28`, borderRadius: 14, padding: '14px 18px' }}>
            <div style={{ color: C.green, fontWeight: 800, fontSize: 18 }}>🎉 You have fixed {fixed.length} issues</div>
            <div style={{ color: C.muted, fontSize: 14, marginTop: 4 }}>Saving ₹{savedSoFar}/month = ₹{savedSoFar * 12}/year</div>
          </div>
        )}
      </Card>

      {/* Donut chart */}
      <Card>
        <Heading children="Where Does Your Money Go?" sub="Tap a colour section to highlight it. The number inside shows percentage of your electricity bill." />
        <ResponsiveContainer width="100%" height={220}>
          <PieChart>
            <Pie data={PIE_DATA} cx="50%" cy="50%" innerRadius={60} outerRadius={90}
              dataKey="value" paddingAngle={3}
              onClick={(_, i) => setSelected(selected === i ? null : i)}>
              {PIE_DATA.map((e, i) => (
                <Cell key={i} fill={e.color}
                  opacity={selected === null || selected === i ? 1 : 0.2}
                  stroke={selected === i ? '#fff' : 'none'} strokeWidth={2} />
              ))}
            </Pie>
            <Tooltip formatter={v => [`${v}%`]} contentStyle={{ background: C.card, border: `1px solid ${C.blue}22`, borderRadius: 12, fontSize: 14 }} />
          </PieChart>
        </ResponsiveContainer>
        <div style={{ textAlign: 'center', marginBottom: 16 }}>
          <div style={{ color: C.muted, fontSize: 14 }}>Total monthly bill</div>
          <div style={{ color: '#fff', fontSize: 30, fontWeight: 900 }}>₹1,840</div>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, justifyContent: 'center' }}>
          {PIE_DATA.map((e, i) => (
            <div key={i} onClick={() => setSelected(selected === i ? null : i)}
              style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', opacity: selected === null || selected === i ? 1 : 0.4 }}>
              <span style={{ width: 12, height: 12, borderRadius: 3, background: e.color, display: 'inline-block' }} />
              <span style={{ fontSize: 13, color: '#fff' }}>{e.name} {e.value}%</span>
            </div>
          ))}
        </div>
      </Card>

      {/* Leakage list */}
      <div>
        <Heading children="Your Biggest Wasters — Ranked" sub="Tap the arrow to learn why it wastes money, then tap 'Fixed!' when you have corrected it." />
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {LEAKS.map((item, i) => {
            const isFixed = fixed.includes(item.id);
            const isOpen = expanded === item.id;
            return (
              <motion.div key={item.id} initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.08 }}>
                <Card style={{ opacity: isFixed ? 0.65 : 1, transition: 'opacity 0.4s' }}>
                  <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 }}>
                    <div style={{ flex: 1 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8, flexWrap: 'wrap' }}>
                        <span style={{ color: isFixed ? C.green : '#fff', fontWeight: 700, fontSize: 16, textDecoration: isFixed ? 'line-through' : 'none' }}>{item.name}</span>
                        {isFixed
                          ? <Pill color={C.green}>✓ Fixed</Pill>
                          : <Pill color={sevColor[item.sev]}>{sevLabel[item.sev]}</Pill>}
                      </div>
                      <div style={{ display: 'flex', gap: 24 }}>
                        <div>
                          <div style={{ color: C.muted, fontSize: 13 }}>Per day</div>
                          <div style={{ color: '#fff', fontWeight: 700, fontSize: 17 }}>₹{item.daily}</div>
                        </div>
                        <div>
                          <div style={{ color: C.muted, fontSize: 13 }}>Per month</div>
                          <div style={{ color: isFixed ? C.green : sevColor[item.sev], fontWeight: 800, fontSize: 20 }}>₹{item.mo}</div>
                        </div>
                      </div>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      <motion.button whileTap={{ scale: 0.93 }}
                        onClick={() => markFixed(item.id, item)}
                        style={{ background: isFixed ? `${C.green}22` : `${C.blue}14`, border: `1.5px solid ${isFixed ? C.green : C.blue}44`, borderRadius: 12, padding: '10px 16px', color: isFixed ? C.green : C.blue, fontSize: 14, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit', minWidth: 76 }}>
                        {isFixed ? 'Undo' : 'Fixed!'}
                      </motion.button>
                      <motion.button whileTap={{ scale: 0.93 }}
                        onClick={() => setExpanded(isOpen ? null : item.id)}
                        style={{ background: `${C.muted}12`, border: `1px solid #ffffff0c`, borderRadius: 12, padding: '10px 12px', color: C.muted, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                        {isOpen ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
                      </motion.button>
                    </div>
                  </div>

                  <AnimatePresence initial={false}>
                    {isOpen && (
                      <motion.div key="exp" initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.25 }}>
                        <div style={{ marginTop: 16, background: C.mid, borderRadius: 14, padding: '16px 18px', fontSize: 15, lineHeight: 1.8 }}>
                          <div style={{ color: C.orange, fontWeight: 700, marginBottom: 8 }}>Why does this waste so much money?</div>
                          <div style={{ color: C.muted, marginBottom: 14 }}>{item.why}</div>
                          <div style={{ color: C.green, fontWeight: 700, marginBottom: 8 }}>How to fix it:</div>
                          <div style={{ color: '#fff' }}>{item.fix}</div>
                        </div>
                      </motion.div>
                    )}
                  </AnimatePresence>
                </Card>
              </motion.div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/* ═══════════════════════════════════════════════════════════
   MODULE 4 — GAMIFICATION / REWARDS
═══════════════════════════════════════════════════════════ */
const LEVELS = [
  { min: 0, max: 200, icon: '⚡', label: 'Energy Rookie', color: '#888888' },
  { min: 201, max: 400, icon: '🌿', label: 'Power Saver', color: C.green },
  { min: 401, max: 600, icon: '💡', label: 'Efficiency Expert', color: C.blue },
  { min: 601, max: 800, icon: '🌍', label: 'Green Warrior', color: '#00CED1' },
  { min: 801, max: 1000, icon: '👑', label: 'Energy Master', color: C.yellow },
];
const lvl = xp => LEVELS.find(l => xp >= l.min && xp <= l.max) || LEVELS[4];
const lvlPct = xp => { const l = lvl(xp); return ((xp - l.min) / (l.max - l.min)) * 100; };

const BADGES = [
  { id: 'b1', icon: '⚡', name: 'First Save', ok: true, tip: 'You saved ₹10 in one sitting' },
  { id: 'b2', icon: '🔥', name: '7-Day Streak', ok: true, tip: 'Saved every day for 7 days!' },
  { id: 'b3', icon: '🏆', name: 'Bill Slasher', ok: true, tip: 'Cut your bill by 20%' },
  { id: 'b4', icon: '💧', name: 'Leak Hunter', ok: true, tip: 'Found 3 hidden power drains' },
  { id: 'b5', icon: '🌙', name: 'Night Owl', ok: true, tip: 'Saved electricity after midnight' },
  { id: 'b6', icon: '☀️', name: 'Solar Shifter', ok: true, tip: 'Used appliances in solar hours' },
  { id: 'b7', icon: '🏅', name: 'Top 10%', ok: true, tip: 'Better saver than 90% of users' },
  { id: 'b8', icon: '🎯', name: 'Goal Crusher', ok: true, tip: 'Completed 10 daily challenges' },
  { id: 'b9', icon: '👥', name: 'Community MVP', ok: false, tip: 'Stay in top rank 30 days in a row' },
  { id: 'ba', icon: '🌱', name: 'Carbon Cutter', ok: false, tip: 'Save 50 kg CO₂ (about 600 units)' },
  { id: 'bb', icon: '⏰', name: 'Peak Avoider', ok: false, tip: 'Skip peak hours for 7 days' },
  { id: 'bc', icon: '💰', name: 'Budget Master', ok: false, tip: 'Stay within budget for 3 months' },
];

const BOARD = [
  { rank: 1, name: 'Priya K.', lvl: 'Energy Master', saved: 1840, xp: 980, m: '🥇' },
  { rank: 2, name: 'Rahul S.', lvl: 'Green Warrior', saved: 1620, xp: 760, m: '🥈' },
  { rank: 3, name: 'Meena R.', lvl: 'Efficiency Expert', saved: 1410, xp: 590, m: '🥉' },
  { rank: 4, name: 'Karthik V.', lvl: 'Power Saver', saved: 1180, xp: 380, m: '#4' },
  { rank: 5, name: 'Divya M.', lvl: 'Power Saver', saved: 980, xp: 320, m: '#5' },
  { rank: 6, name: 'You', lvl: 'Efficiency Expert', saved: 940, xp: 520, m: '#6', me: true },
];

function Module4({ addToast }) {
  const [xp, setXp] = usePersistence('bsa_xp', 520);
  const [challenges, setChallenges] = usePersistence('bsa_challenges', [
    { id: 1, label: "Keep today's bill under ₹50", pts: 100, prog: 60, done: false },
    { id: 2, label: "Turn off AC for 2 hours", pts: 75, prog: 80, done: false },
    { id: 3, label: "Don't use the geyser before 9 AM", pts: 50, prog: 0, done: false },
  ]);
  const [floating, setFloating] = useState(null);
  const [tip, setTip] = useState(null);
  const [levelUp, setLevelUp] = useState(false);

  const level = lvl(xp);
  const pct = lvlPct(xp);

  const complete = ch => {
    if (ch.done) return;
    const newXp = xp + ch.pts;
    if (lvl(newXp).label !== level.label) { setLevelUp(true); setTimeout(() => setLevelUp(false), 3500); }
    setXp(newXp);
    setChallenges(p => p.map(c => c.id === ch.id ? { ...c, done: true, prog: 100 } : c));
    setFloating(ch.id); setTimeout(() => setFloating(null), 1400);
    addToast('🎉', `Excellent! +${ch.pts} points for: "${ch.label}"`);
  };

  const today = new Date();
  const heatmap = Array.from({ length: 30 }, (_, i) => {
    const d = new Date(today); d.setDate(today.getDate() - 29 + i);
    const past = 29 - i;
    return { d, ok: past < 7 || (past >= 14 && past < 21) || (past >= 23 && past < 26) };
  });

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 28 }}>

      {/* Level-up overlay */}
      <AnimatePresence>
        {levelUp && (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
            style={{ position: 'fixed', inset: 0, zIndex: 9990, background: `${C.bg}f0`, display: 'flex', alignItems: 'center', justifyContent: 'center', flexDirection: 'column', gap: 18 }}>
            <motion.div initial={{ scale: 0.4 }} animate={{ scale: 1 }} transition={{ type: 'spring', stiffness: 260, damping: 14 }} style={{ fontSize: 96 }}>👑</motion.div>
            <div style={{ color: C.yellow, fontSize: 40, fontWeight: 900 }}>LEVEL UP!</div>
            <div style={{ color: '#fff', fontSize: 22 }}>You are now: {lvl(xp).label}</div>
            <div style={{ color: C.muted, fontSize: 16, marginTop: 4 }}>Keep saving to reach the next level!</div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* XP card */}
      <Card accent={level.color}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 18 }}>
          <div>
            <div style={{ color: C.muted, fontSize: 13, fontWeight: 600, marginBottom: 6 }}>Your Energy Level</div>
            <div style={{ color: '#fff', fontWeight: 900, fontSize: 26 }}>{level.icon} {level.label}</div>
            <div style={{ color: C.muted, fontSize: 14, marginTop: 6 }}>You have <strong style={{ color: '#fff' }}>{xp} points</strong></div>
          </div>
          <div style={{ width: 72, height: 72, borderRadius: '50%', background: `${level.color}18`, border: `3px solid ${level.color}55`, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 32 }}>
            {level.icon}
          </div>
        </div>
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8, fontSize: 14, color: C.muted }}>
            <span>Progress to next level</span>
            <span style={{ color: level.color, fontWeight: 700 }}>{Math.round(pct)}%</span>
          </div>
          <div style={{ height: 14, background: `${C.muted}1A`, borderRadius: 7, overflow: 'hidden' }}>
            <motion.div initial={{ width: 0 }} animate={{ width: `${pct}%` }} transition={{ duration: 1.4, ease: 'easeOut' }}
              style={{ height: '100%', background: `linear-gradient(90deg, ${level.color}, ${level.color}88)`, borderRadius: 7 }} />
          </div>
        </div>
        <div style={{ color: C.muted, fontSize: 14, marginTop: 12 }}>Complete challenges to earn points. Save electricity = earn points!</div>
      </Card>

      {/* Challenges */}
      <div>
        <Heading children="Today's Challenges" sub="Finish a task, then tap the green button to claim your points." />
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {challenges.map(ch => (
            <Card key={ch.id} style={{ position: 'relative' }}>
              {floating === ch.id && (
                <motion.div initial={{ y: 0, opacity: 1 }} animate={{ y: -56, opacity: 0 }} transition={{ duration: 1.2 }}
                  style={{ position: 'absolute', top: 12, left: '50%', transform: 'translateX(-50%)', color: C.yellow, fontWeight: 900, fontSize: 24, zIndex: 20, pointerEvents: 'none' }}>
                  +{ch.pts} pts!
                </motion.div>
              )}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                <div style={{ color: '#fff', fontWeight: 700, fontSize: 16, flex: 1, paddingRight: 12, lineHeight: 1.5 }}>{ch.label}</div>
                <Pill color={C.yellow}>{ch.pts} pts</Pill>
              </div>
              <div style={{ color: C.muted, fontSize: 14, marginBottom: 8 }}>
                Progress: {ch.prog}%{ch.prog >= 80 && !ch.done ? ' 🔥 Almost done!' : ''}
              </div>
              <div style={{ height: 10, background: `${C.muted}1A`, borderRadius: 5, overflow: 'hidden', marginBottom: 14 }}>
                <motion.div initial={{ width: 0 }} animate={{ width: `${ch.prog}%` }} transition={{ duration: 0.9 }}
                  style={{ height: '100%', background: ch.done ? C.green : ch.prog >= 70 ? C.orange : C.blue, borderRadius: 5 }} />
              </div>
              {!ch.done
                ? <motion.button whileTap={{ scale: 0.96 }} onClick={() => complete(ch)}
                  style={{ background: `${C.green}18`, border: `1.5px solid ${C.green}44`, borderRadius: 12, padding: '13px 20px', color: C.green, fontWeight: 700, fontSize: 15, cursor: 'pointer', fontFamily: 'inherit', width: '100%', minHeight: 48 }}>
                  ✓ I did this! Claim {ch.pts} points
                </motion.button>
                : <div style={{ background: `${C.green}14`, border: `1px solid ${C.green}33`, borderRadius: 12, padding: '13px', textAlign: 'center', color: C.green, fontWeight: 700, fontSize: 15 }}>
                  ✓ Completed — Points added!
                </div>}
            </Card>
          ))}
        </div>
      </div>

      {/* Badges */}
      <div>
        <Heading children="Your Badges" sub="Coloured badges are earned. Grey badges (🔒) are locked. Hover or tap to see how to earn them." />
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(170px, 1fr))', gap: 16 }}>
          {BADGES.map(b => (
            <div key={b.id}
              onMouseEnter={() => setTip(b.id)} onMouseLeave={() => setTip(null)}
              onClick={() => setTip(tip === b.id ? null : b.id)}
              style={{
                background: C.card, border: `1px solid ${b.ok ? C.yellow + '28' : '#ffffff08'}`,
                borderRadius: 18, padding: '22px 16px', textAlign: 'center',
                position: 'relative', cursor: 'pointer',
                filter: b.ok ? 'none' : 'grayscale(0.7)', opacity: b.ok ? 1 : 0.45,
              }}>
              <div style={{ fontSize: 36, marginBottom: 10 }}>{b.icon}</div>
              <div style={{ color: b.ok ? '#fff' : C.muted, fontWeight: 700, fontSize: 14, lineHeight: 1.3 }}>{b.name}</div>
              {!b.ok && <div style={{ position: 'absolute', top: 10, right: 10 }}><Lock size={14} color={C.muted} /></div>}
              {tip === b.id && (
                <div style={{ position: 'absolute', bottom: '110%', left: '50%', transform: 'translateX(-50%)', background: C.mid, border: `1px solid ${C.blue}33`, borderRadius: 12, padding: '10px 16px', fontSize: 13, color: '#fff', zIndex: 100, lineHeight: 1.6, width: 200, boxShadow: `0 4px 24px #000` }}>
                  {b.ok ? `✓ Earned: ${b.tip}` : `🔒 To earn: ${b.tip}`}
                </div>
              )}
            </div>
          ))}
        </div>
      </div>

      {/* Leaderboard */}
      <div>
        <Heading children="Savings Leaderboard" sub="How you rank against other families in your area. The more you save, the higher you climb!" />
        <Card>
          {BOARD.map((r, i) => (
            <div key={r.rank} style={{
              display: 'flex', alignItems: 'center', gap: 14, padding: '16px 14px',
              borderBottom: i < BOARD.length - 1 ? `1px solid #ffffff08` : 'none',
              background: r.me ? `${C.blue}12` : 'transparent',
              borderRadius: r.me ? 12 : 0,
              margin: r.me ? '2px 0' : 0,
            }}>
              <span style={{ fontSize: 22, minWidth: 32, textAlign: 'center', fontWeight: 800 }}>{r.m}</span>
              <div style={{ flex: 1 }}>
                <div style={{ color: r.me ? C.blue : '#fff', fontWeight: r.me ? 800 : 600, fontSize: 16 }}>{r.name}</div>
                <div style={{ color: C.muted, fontSize: 13, marginTop: 2 }}>{r.lvl}</div>
              </div>
              <div style={{ textAlign: 'right' }}>
                <div style={{ color: C.green, fontWeight: 700, fontSize: 16 }}>₹{r.saved.toLocaleString('en-IN')}</div>
                <div style={{ color: C.yellow, fontSize: 13 }}>{r.xp} pts</div>
              </div>
            </div>
          ))}
          <div style={{ background: `${C.orange}0e`, border: `1px solid ${C.orange}33`, borderRadius: 14, padding: '14px 16px', marginTop: 14, textAlign: 'center' }}>
            <div style={{ color: C.orange, fontWeight: 700, fontSize: 16 }}>🔥 Just 60 points away from Top 5!</div>
            <div style={{ color: C.muted, fontSize: 14, marginTop: 4 }}>Finish one more challenge to move up.</div>
          </div>
        </Card>
      </div>

      {/* Streak heatmap */}
      <div>
        <Heading children="Your Saving Streak 🔥" sub="Green square = day you saved electricity. Keep the streak going every day!" />
        <Card>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 18 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <motion.span animate={{ scale: [1, 1.2, 1] }} transition={{ repeat: Infinity, duration: 1 }} style={{ fontSize: 30 }}>🔥</motion.span>
              <div style={{ color: '#fff', fontWeight: 900, fontSize: 22 }}>7 days in a row!</div>
            </div>
            <div style={{ textAlign: 'right' }}>
              <div style={{ color: C.muted, fontSize: 13 }}>Best ever</div>
              <div style={{ color: C.yellow, fontWeight: 700, fontSize: 20 }}>14 days</div>
            </div>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(10, 1fr)', gap: 6, marginBottom: 14 }}>
            {heatmap.map((d, i) => (
              <motion.div key={i} initial={{ opacity: 0, scale: 0.5 }} animate={{ opacity: 1, scale: 1 }} transition={{ delay: i * 0.02 }}
                title={d.d.toLocaleDateString('en-IN')}
                style={{ aspectRatio: '1', borderRadius: 6, background: d.ok ? `${C.green}77` : `${C.muted}1A` }} />
            ))}
          </div>
          <div style={{ display: 'flex', gap: 18, fontSize: 14, color: C.muted }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{ width: 14, height: 14, background: `${C.green}77`, borderRadius: 3, display: 'inline-block' }} />Saved money
            </span>
            <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{ width: 14, height: 14, background: `${C.muted}1A`, borderRadius: 3, display: 'inline-block' }} />Missed day
            </span>
          </div>
        </Card>
      </div>
    </div>
  );
}

/* ═══════════════════════════════════════════════════════════
   MODULE 5 — SMART BRIEFING
═══════════════════════════════════════════════════════════ */
function Module5({ addToast }) {
  const [budget, setBudget] = usePersistence('bsa_budget', 1800);
  const [editBudget, setEditBudget] = useState(false);
  const [budgetInput, setBudgetInput] = useState(budget);
  const [billUnits] = usePersistence('bsa_bill_units', '165');
  const [billAmount] = usePersistence('bsa_bill_amount', '1840');

  const now = new Date();
  const h = now.getHours();
  const greeting = h < 12 ? 'Good Morning' : h < 17 ? 'Good Afternoon' : 'Good Evening';

  const spent = +(billAmount) * 0.67 || 1240;
  const dom = now.getDate();
  const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const projected = Math.round((spent / dom) * daysInMonth);
  const pct = Math.round((spent / budget) * 100);
  const over = projected - budget;
  const projColor = pct > 90 ? C.red : pct > 70 ? C.orange : C.green;
  const timePct = (h * 60 + now.getMinutes()) / (24 * 60) * 100;

  const tips = [
    { t: 'Heat Geyser at 6 PM', why: 'Not in the morning — avoids peak hours', save: 18 },
    { t: 'Set AC to 24°C tonight', why: '1°C change saves ₹30 per month', save: 30 },
    { t: 'Unplug chargers at night', why: 'Idle chargers waste 6W continuously', save: 14 },
  ];

  const compareData = [
    { name: 'Yesterday', you: 72, avg: 91 },
    { name: 'Same day\nlast week', you: 68, avg: 90 },
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 28 }}>

      {/* Morning card */}
      <Card accent={C.green}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 20 }}>
          <div>
            <div style={{ color: C.muted, fontSize: 13, fontWeight: 600, marginBottom: 6 }}>Daily Overview</div>
            <div style={{ color: '#fff', fontWeight: 900, fontSize: 26 }}>{greeting}! ☀️</div>
          </div>
          <Pill color={pct < 75 ? C.green : C.orange}>{pct < 75 ? 'On Track ✓' : 'Watch Budget ⚠️'}</Pill>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
          <div style={{ background: `${C.green}0e`, border: `1px solid ${C.green}22`, borderRadius: 16, padding: '18px' }}>
            <div style={{ color: C.muted, fontSize: 13, marginBottom: 8 }}>Expected bill today</div>
            <div style={{ color: C.green, fontSize: 34, fontWeight: 900 }}>₹{Math.round((projected - spent) / (daysInMonth - dom + 1))}</div>
            <div style={{ color: C.muted, fontSize: 13, marginTop: 6 }}>Based on your pattern</div>
          </div>
          <div style={{ background: `${C.orange}0e`, border: `1px solid ${C.orange}22`, borderRadius: 16, padding: '18px' }}>
            <div style={{ color: C.muted, fontSize: 13, marginBottom: 8 }}>Chennai weather today</div>
            <div style={{ color: C.orange, fontSize: 22, fontWeight: 800 }}>34°C 🌡️</div>
            <div style={{ color: C.muted, fontSize: 13, marginTop: 6 }}>AC will be needed more</div>
          </div>
        </div>

        <div style={{ marginTop: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
          {tips.map((t, i) => (
            <motion.div key={i} initial={{ opacity: 0, x: -12 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: i * 0.1 }}
              style={{ background: `${C.blue}0c`, border: `1px solid ${C.blue}22`, borderRadius: 14, padding: '14px 18px', display: 'flex', alignItems: 'center', gap: 14 }}>
              <div style={{ flex: 1 }}>
                <div style={{ color: '#fff', fontWeight: 700, fontSize: 15 }}>{t.t}</div>
                <div style={{ color: C.muted, fontSize: 13, marginTop: 4 }}>{t.why}</div>
              </div>
              <div style={{ color: C.green, fontWeight: 800, fontSize: 17, flexShrink: 0 }}>₹{t.save}/day</div>
            </motion.div>
          ))}
        </div>
      </Card>

      {/* Timeline */}
      <Card>
        <Heading children="Today's Electricity Timeline" sub="Shows the full day. Green area = best time to use heavy appliances. Red lines = expensive moments to avoid." />
        <div style={{ position: 'relative', height: 52, background: C.mid, borderRadius: 12, overflow: 'hidden' }}>
          <div style={{
            position: 'absolute', left: `${(11 / 24) * 100}%`, width: `${(5 / 24) * 100}%`, top: 0, bottom: 0,
            background: `${C.green}22`, borderLeft: `2px solid ${C.green}55`, borderRight: `2px solid ${C.green}55`,
          }}>
            <div style={{ position: 'absolute', top: 6, left: 6, fontSize: 11, color: C.green, fontWeight: 700, whiteSpace: 'nowrap' }}>Best: 11AM–4PM</div>
          </div>
          {[{ t: 7.5, lbl: '7:30AM' }, { t: 18.5, lbl: '6:30PM' }].map(({ t, lbl }) => (
            <div key={lbl} style={{ position: 'absolute', left: `${(t / 24) * 100}%`, top: 0, bottom: 0, width: 2, background: C.red }}>
              <div style={{ position: 'absolute', top: 6, left: 4, fontSize: 11, color: C.red, fontWeight: 700, whiteSpace: 'nowrap' }}>{lbl}</div>
            </div>
          ))}
          <motion.div animate={{ left: `${timePct}%` }} transition={{ duration: 1 }}
            style={{ position: 'absolute', top: 0, bottom: 0, width: 3, background: C.blue, zIndex: 10 }}>
            <div style={{ position: 'absolute', bottom: 5, left: 5, fontSize: 11, color: C.blue, fontWeight: 700, whiteSpace: 'nowrap' }}>▲ Now</div>
          </motion.div>
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 8, fontSize: 13, color: C.muted }}>
          <span>12 AM</span><span>6 AM</span><span>12 PM</span><span>6 PM</span><span>12 AM</span>
        </div>
        <div style={{ marginTop: 14, background: `${C.orange}0e`, border: `1px solid ${C.orange}28`, borderRadius: 12, padding: '12px 16px', fontSize: 14, color: C.muted, lineHeight: 1.7 }}>
          ⚡ At 7:30 AM, your geyser and AC run at the same time — that spike costs <strong style={{ color: C.orange }}>₹4.80 in 15 minutes</strong>.
        </div>
      </Card>

      {/* Yesterday comparison */}
      <Card>
        <Heading children="How Did You Do Yesterday?" sub="Your spending vs. other households in your area on the same day last week." />
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginBottom: 18 }}>
          <StatBox label="You spent yesterday" value="₹72.40" color={C.blue} />
          <StatBox label="You saved vs average" value="₹18.20" color={C.green} sub="You used less than 73% of nearby homes" />
        </div>
        <ResponsiveContainer width="100%" height={180}>
          <BarChart data={compareData} margin={{ top: 10, right: 10, left: -20, bottom: 5 }}>
            <CartesianGrid strokeDasharray="3 3" stroke={`${C.muted}18`} />
            <XAxis dataKey="name" tick={{ fill: C.muted, fontSize: 13 }} />
            <YAxis tick={{ fill: C.muted, fontSize: 11 }} />
            <Tooltip contentStyle={{ background: C.card, border: `1px solid ${C.blue}22`, borderRadius: 12, fontSize: 14 }} />
            <Bar dataKey="you" fill={C.blue} name="You" radius={[6, 6, 0, 0]} />
            <Bar dataKey="avg" fill={`${C.muted}55`} name="Average" radius={[6, 6, 0, 0]} />
            <Legend wrapperStyle={{ fontSize: 14 }} />
          </BarChart>
        </ResponsiveContainer>
        <div style={{ background: `${C.green}0e`, border: `1px solid ${C.green}28`, borderRadius: 14, padding: '14px 16px', marginTop: 14, textAlign: 'center' }}>
          <div style={{ color: C.green, fontWeight: 700, fontSize: 17 }}>🏆 Better than 73% of nearby homes!</div>
          <div style={{ color: C.muted, fontSize: 14, marginTop: 4 }}>Keep going — you are doing great.</div>
        </div>
      </Card>

      {/* Budget tracker */}
      <Card>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 18 }}>
          <Heading children="Monthly Budget" sub="" />
          <motion.button whileTap={{ scale: 0.95 }}
            onClick={() => { setEditBudget(p => !p); setBudgetInput(budget); }}
            style={{ background: `${C.blue}14`, border: `1px solid ${C.blue}33`, borderRadius: 12, padding: '10px 18px', color: C.blue, fontSize: 14, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit', flexShrink: 0, marginTop: -2 }}>
            {editBudget ? 'Cancel' : 'Change Budget'}
          </motion.button>
        </div>

        <AnimatePresence>
          {editBudget && (
            <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} style={{ marginBottom: 16 }}>
              <div style={{ display: 'flex', gap: 10 }}>
                <input type="number" value={budgetInput} onChange={e => setBudgetInput(+e.target.value)}
                  placeholder="Your monthly bill target (₹)" aria-label="Budget"
                  style={{ flex: 1, background: C.mid, border: `1.5px solid ${C.blue}33`, borderRadius: 12, padding: '13px 16px', color: '#fff', fontSize: 16, outline: 'none', fontFamily: 'inherit' }} />
                <motion.button whileTap={{ scale: 0.96 }}
                  onClick={() => { setBudget(budgetInput); setEditBudget(false); addToast('💰', `Budget updated to ₹${budgetInput.toLocaleString('en-IN')} per month.`); }}
                  style={{ background: `${C.green}18`, border: `1.5px solid ${C.green}44`, borderRadius: 12, padding: '13px 20px', color: C.green, fontWeight: 700, fontSize: 15, cursor: 'pointer', fontFamily: 'inherit' }}>
                  Save
                </motion.button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 15, marginBottom: 10 }}>
          <span style={{ color: C.muted }}>Spent so far: <strong style={{ color: '#fff' }}>₹{spent.toLocaleString('en-IN')}</strong></span>
          <span style={{ color: C.muted }}>Budget: <strong style={{ color: '#fff' }}>₹{budget.toLocaleString('en-IN')}</strong></span>
        </div>

        <div style={{ height: 16, background: `${C.muted}1A`, borderRadius: 8, overflow: 'hidden', marginBottom: 10 }}>
          <motion.div initial={{ width: 0 }} animate={{ width: `${Math.min(100, pct)}%` }} transition={{ duration: 1.2 }}
            style={{ height: '100%', background: projColor, borderRadius: 8 }} />
        </div>
        <div style={{ textAlign: 'center', color: C.muted, fontSize: 15, marginBottom: 18 }}>
          You have used <strong style={{ color: projColor, fontSize: 20 }}>{pct}%</strong> of your ₹{budget.toLocaleString('en-IN')} budget
        </div>

        {over > 0
          ? <div style={{ background: `${C.orange}0e`, border: `1px solid ${C.orange}33`, borderRadius: 14, padding: '16px 18px' }}>
            <div style={{ color: C.orange, fontWeight: 700, fontSize: 16 }}>⚠️ May go over budget this month</div>
            <div style={{ color: '#fff', fontSize: 15, marginTop: 8, lineHeight: 1.7 }}>Estimated bill: ₹{projected.toLocaleString('en-IN')} — ₹{over} over your target</div>
            <div style={{ color: C.muted, fontSize: 14, marginTop: 6 }}>Tip: Skip AC for 1 hour each evening to stay within budget.</div>
          </div>
          : <div style={{ background: `${C.green}0e`, border: `1px solid ${C.green}28`, borderRadius: 14, padding: '16px 18px' }}>
            <div style={{ color: C.green, fontWeight: 700, fontSize: 16 }}>✓ You are on track this month!</div>
            <div style={{ color: C.muted, fontSize: 15, marginTop: 8 }}>Projected bill: ₹{projected.toLocaleString('en-IN')} — within your ₹{budget.toLocaleString('en-IN')} target</div>
          </div>}
      </Card>
    </div>
  );
}

/* ═══════════════════════════════════════════════════════════
   ROOT APP
═══════════════════════════════════════════════════════════ */
const TABS = [
  { id: 'arena', icon: '⚡', label: 'Live Meter' },
  { id: 'predict', icon: '📈', label: 'Predict' },
  { id: 'leakage', icon: '🔍', label: 'Leakage' },
  { id: 'games', icon: '🎮', label: 'Rewards' },
  { id: 'briefing', icon: '📋', label: 'Summary' },
];

export default function App() {
  const [tab, setTab] = usePersistence('bsa_tab', 'arena');
  const [prevTab, setPrevTab] = useState(tab);
  const { list: toasts, add: addToast, rem: removeToast } = useToast();

  // header counter — reads from localStorage bsa_live every 2s
  const [headerVal, setHeaderVal] = useState(() => {
    try { const raw = localStorage.getItem('bsa_live'); return raw ? JSON.parse(raw).value : 0; } catch { return 0; }
  });
  // header kWh — reads from bsa_kwh
  const [headerKwh, setHeaderKwh] = useState(() => {
    try { const raw = localStorage.getItem('bsa_kwh'); return raw ? JSON.parse(raw).value : 0; } catch { return 0; }
  });
  useEffect(() => {
    const iv = setInterval(() => {
      try {
        const raw = localStorage.getItem('bsa_live');
        if (raw) setHeaderVal(JSON.parse(raw).value);
        const kraw = localStorage.getItem('bsa_kwh');
        if (kraw) setHeaderKwh(JSON.parse(kraw).value);
      } catch { }
    }, 2000);
    return () => clearInterval(iv);
  }, []);

  const tabIdx = TABS.findIndex(t => t.id === tab);
  const prevIdx = TABS.findIndex(t => t.id === prevTab);
  const dir = tabIdx >= prevIdx ? 1 : -1;

  const switchTab = id => { setPrevTab(tab); setTab(id); };

  const module = {
    arena: <Module1 addToast={addToast} />,
    predict: <Module2 />,
    leakage: <Module3 addToast={addToast} />,
    games: <Module4 addToast={addToast} />,
    briefing: <Module5 addToast={addToast} />,
  }[tab] ?? null;

  return (
    <div style={{ background: C.bg, minHeight: '100vh', fontFamily: "'Inter', system-ui, sans-serif", color: '#fff' }}>

      {/* HEADER */}
      <header style={{
        position: 'sticky', top: 0, zIndex: 200,
        background: `${C.bg}f2`, backdropFilter: 'blur(20px)',
        borderBottom: `1px solid #ffffff0c`,
        height: 66, padding: '0 18px',
        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <motion.span animate={{ scale: [1, 1.18, 1] }} transition={{ repeat: Infinity, duration: 2 }} style={{ fontSize: 22 }}>⚡</motion.span>
          <span style={{
            fontWeight: 900, fontSize: 20, letterSpacing: '-0.5px',
            background: `linear-gradient(90deg, ${C.blue}, ${C.green})`,
            WebkitBackgroundClip: 'text', WebkitTextFillColor: 'transparent',
          }}>BillShock Arena</span>
        </div>

        {/* Header stats: Today ₹ + Units */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flex: 1, justifyContent: 'center' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, background: `${C.green}10`, border: `1px solid ${C.green}22`, borderRadius: 10, padding: '5px 12px' }}>
            <span style={{ color: C.muted, fontSize: 12 }}>Today:</span>
            <span style={{ color: C.green, fontWeight: 800, fontSize: 14 }}>₹{headerVal.toFixed(2)}</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, background: `${C.yellow}10`, border: `1px solid ${C.yellow}22`, borderRadius: 10, padding: '5px 12px' }}>
            <span style={{ color: C.muted, fontSize: 12 }}>Units:</span>
            <span style={{ color: C.yellow, fontWeight: 800, fontSize: 14 }}>{headerKwh.toFixed(2)} kWh</span>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <div style={{ width: 38, height: 38, borderRadius: '50%', background: `linear-gradient(135deg,${C.blue},${C.green})`, display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 900, fontSize: 16, color: '#000' }}>D</div>
        </div>
      </header>

      <ToastStack list={toasts} rem={removeToast} />

      {/* MAIN */}
      <main style={{ maxWidth: 1000, margin: '0 auto', padding: '24px 20px 96px' }}>
        <AnimatePresence mode="wait" initial={false}>
          <motion.div key={tab}
            initial={{ x: dir * 48, opacity: 0 }}
            animate={{ x: 0, opacity: 1 }}
            exit={{ x: dir * -48, opacity: 0 }}
            transition={{ duration: 0.22, ease: 'easeInOut' }}>
            {module}
          </motion.div>
        </AnimatePresence>
      </main>

      {/* BOTTOM NAV */}
      <nav style={{
        position: 'fixed', bottom: 0, left: 0, right: 0,
        background: `${C.card}f6`, backdropFilter: 'blur(20px)',
        borderTop: `1px solid #ffffff0c`,
        display: 'flex', height: 70, zIndex: 200,
      }}>
        {TABS.map(t => {
          const on = tab === t.id;
          return (
            <motion.button key={t.id} whileTap={{ scale: 0.86 }}
              onClick={() => switchTab(t.id)}
              aria-label={`Go to ${t.label}`}
              style={{
                flex: 1, background: 'none', border: 'none', cursor: 'pointer',
                display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 4,
                position: 'relative', padding: '8px 4px',
              }}>
              {on && (
                <motion.div layoutId="nav-indicator"
                  style={{ position: 'absolute', top: 0, left: '20%', right: '20%', height: 2.5, background: C.blue, borderRadius: 2, boxShadow: `0 0 8px ${C.blue}` }} />
              )}
              <motion.span animate={{ y: on ? -1 : 0, scale: on ? 1.12 : 1 }} transition={{ type: 'spring', stiffness: 400, damping: 28 }}>
                <span style={{ fontSize: 24 }}>{t.icon}</span>
              </motion.span>
              <span style={{ fontSize: 12, color: on ? C.blue : C.muted, fontWeight: on ? 700 : 400, lineHeight: 1 }}>{t.label}</span>
            </motion.button>
          );
        })}
      </nav>
    </div>
  );
}
