'use client';

import { Bath, BedDouble, Building2, Plus, Save, SlidersHorizontal, Sparkles, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  ACCESS_TYPES,
  BABY_COT_OPTIONS,
  BATH_TYPES,
  countTotalBeds,
  FLOOR_LEVELS,
  formatBedroomBedsSummary,
  KITCHEN_TYPES,
  LAUNDRY_TYPES,
  UNIT_TYPES,
  YES_NO_NA,
  type AccessType,
  type BabyCotOption,
  type BathSpec,
  type BathType,
  type BedroomSpec,
  type FloorLevel,
  type KitchenType,
  type LaundryType,
  type PropertySpecs,
  type ToiletSpec,
  type UnitType,
  type YesNoNa,
} from '@/lib/property-specs';

interface PropertySpecsCardProps {
  propertyId: number;
  propertyName: string;
  specs: PropertySpecs;
  isOwner: boolean;
  onSaved: (next: PropertySpecs) => Promise<void> | void;
  onToast: (msg: string, tone?: 'ok' | 'err') => void;
}

export function PropertySpecsCard({
  propertyId,
  propertyName,
  specs,
  isOwner,
  onSaved,
  onToast,
}: PropertySpecsCardProps) {
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [draft, setDraft] = useState<PropertySpecs>(specs);

  // Only close editor when switching to a DIFFERENT property; never close on background SSE refreshes
  useEffect(() => {
    setDraft(specs);
    setEditing(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [propertyId]);

  // Sync fresh specs into draft only when the editor is NOT open
  useEffect(() => {
    if (!editing) {
      setDraft(specs);
    }
  }, [specs, editing]);

  const totalBeds = countTotalBeds(specs);

  async function handleSave() {
    setSaving(true);
    try {
      const res = await fetch('/api/properties', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ propertyId, specs: draft }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not save specs');
      setEditing(false);
      onToast(`${propertyName} specs saved`);
      await onSaved(data.specs || draft);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Save failed', 'err');
    } finally {
      setSaving(false);
    }
  }

  function updateBedroom(idx: number, patch: Partial<BedroomSpec>) {
    setDraft((d) => ({
      ...d,
      bedrooms: d.bedrooms.map((b, i) => (i === idx ? { ...b, ...patch } : b)),
    }));
  }

  function updateToilet(idx: number, patch: Partial<ToiletSpec>) {
    setDraft((d) => ({
      ...d,
      toilets: d.toilets.map((t, i) => (i === idx ? { ...t, ...patch } : t)),
    }));
  }

  function updateBath(idx: number, patch: Partial<BathSpec>) {
    setDraft((d) => ({
      ...d,
      baths: d.baths.map((b, i) => (i === idx ? { ...b, ...patch } : b)),
    }));
  }

  const topMetrics: Array<[string, string]> = [
    ['Type', specs.unitType],
    ['Floors', specs.floors !== null ? `${specs.floors}F` : 'NA'],
    ['Unit Floor', specs.unitFloor],
    ['Access', specs.access],
    ['Area', specs.areaSqm !== null ? `${specs.areaSqm} m²` : 'NA'],
    ['Max Guests', specs.maxGuests !== null ? `${specs.maxGuests}` : 'NA'],
    ['Bedrooms', `${specs.bedrooms.length}`],
    ['Beds', totalBeds > 0 ? `${totalBeds}` : 'NA'],
    ['Toilets', specs.toilets.length > 0 ? `${specs.toilets.length}` : 'NA'],
    ['Baths', specs.baths.length > 0 ? `${specs.baths.length}` : 'NA'],
  ];

  const equipmentPairs: Array<[string, string]> = [
    ['Kitchen', specs.kitchen],
    ['Laundry', specs.laundry],
    ['AC', specs.ac],
    ['Heating', specs.heating],
    ['TVs', specs.tvCount !== null ? `${specs.tvCount}` : 'NA'],
    ['Parking', specs.parkingSpaces],
    ['Ski Storage', specs.skiStorage],
    ['Smoking', specs.smoking],
    ['Pets', specs.pets],
    ['Baby Cot', specs.babyCot],
  ];

  return (
    <section className="rounded-2xl bg-[var(--surface)] border border-[var(--border)] overflow-hidden shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
      {/* Header */}
      <div className="px-4 py-3 border-b border-[var(--border)] flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-7 h-7 rounded-lg bg-blue-500/12 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0">
            <Building2 className="w-4 h-4" />
          </div>
          <h2 className="text-[15px] font-semibold text-[var(--text)] truncate">Unit Specs</h2>
        </div>
        {isOwner && (
          <button
            type="button"
            onClick={() => {
              if (editing) {
                setEditing(false);
              } else {
                setDraft(specs);
                setEditing(true);
              }
            }}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[12px] font-semibold cursor-pointer transition-colors ${
              editing
                ? 'bg-[var(--accent)] text-white'
                : 'bg-[var(--accent-soft)] text-[var(--accent)] hover:opacity-85'
            }`}
          >
            <SlidersHorizontal className="w-3 h-3" />
            <span>{editing ? 'Close' : 'Edit Specs'}</span>
          </button>
        )}
      </div>

      {/* Compact KPI Strip (view mode only) */}
      {!editing && (
        <div className="grid grid-cols-2 sm:grid-cols-5 lg:grid-cols-5 xl:grid-cols-10 divide-y sm:divide-y-0 sm:divide-x divide-[var(--border)] border-b border-[var(--border)] bg-[var(--surface-2)]/30">
          {topMetrics.map(([label, val]) => (
            <div key={label} className="px-3 py-2.5 min-w-0" title={`${label}: ${val}`}>
              <div
                className="text-[10.5px] font-medium uppercase tracking-wider text-[var(--text-secondary)] truncate"
                title={label}
              >
                {label}
              </div>
              <div
                className={`text-[13.5px] font-semibold tabular-nums truncate ${
                  val === 'NA' ? 'text-[var(--text-secondary)]/60' : 'text-[var(--text)]'
                }`}
                title={val}
              >
                {val}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Structured Layout: Bedrooms | Toilets & Baths, then full-width Amenities row */}
      {!editing ? (
        <div>
          <div className="grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x divide-[var(--border)]">
            {/* Bedrooms */}
            <div className="p-4 space-y-2">
              <div className="flex items-center gap-1.5 text-[11.5px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                <BedDouble className="w-3.5 h-3.5 text-blue-500" />
                <span>Bedrooms ({specs.bedrooms.length})</span>
              </div>
              {specs.bedrooms.length === 0 ? (
                <div className="text-[12.5px] text-[var(--text-secondary)]">NA</div>
              ) : (
                <div className="grid grid-cols-1 min-[1100px]:grid-cols-2 gap-1.5">
                  {specs.bedrooms.map((b, i) => (
                    <div
                      key={`${b.name}-${i}`}
                      className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[var(--surface-2)]/55 text-[12.5px] min-w-0"
                    >
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="font-semibold text-[var(--text)] truncate" title={b.name}>{b.name}</span>
                        <span className="px-1.5 py-0.5 rounded text-[11px] font-medium bg-[var(--surface)] border border-[var(--border)] text-[var(--text-secondary)] tabular-nums shrink-0" title={`Floor: ${b.floor}`}>
                          {b.floor}
                        </span>
                      </div>
                      <div className="flex items-center gap-1 min-w-0 shrink-0">
                        <span className="font-medium text-[var(--text)] tabular-nums" title={formatBedroomBedsSummary(b)}>{formatBedroomBedsSummary(b)}</span>
                        {b.note && (
                          <span className="text-[11px] text-[var(--text-secondary)] truncate max-w-[85px]" title={b.note}>
                            · {b.note}
                          </span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Toilets & Baths */}
            <div className="p-4 space-y-3">
              <div className="space-y-1.5">
                <div className="flex items-center gap-1.5 text-[11.5px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                  <Bath className="w-3.5 h-3.5 text-teal-500" />
                  <span>Toilets ({specs.toilets.length || 'NA'})</span>
                </div>
                {specs.toilets.length === 0 ? (
                  <div className="text-[12.5px] text-[var(--text-secondary)]">NA</div>
                ) : (
                  <div className="space-y-1.5">
                    {specs.toilets.map((t, i) => (
                      <div
                        key={`${t.label}-${i}`}
                        className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[var(--surface-2)]/55 text-[12.5px]"
                      >
                        <span className="font-semibold text-[var(--text)]">{t.label}</span>
                        <div className="flex items-center gap-1.5">
                          <span className="px-1.5 py-0.5 rounded text-[11px] font-medium bg-[var(--surface)] border border-[var(--border)] text-[var(--text-secondary)] tabular-nums">
                            {t.floor}
                          </span>
                          {t.washlet !== 'NA' && (
                            <span className="text-[11px] text-[var(--text-secondary)]">
                              Washlet: {t.washlet}
                            </span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="space-y-1.5">
                <div className="text-[11.5px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                  Baths & Showers ({specs.baths.length || 'NA'})
                </div>
                {specs.baths.length === 0 ? (
                  <div className="text-[12.5px] text-[var(--text-secondary)]">NA</div>
                ) : (
                  <div className="space-y-1.5">
                    {specs.baths.map((b, i) => (
                      <div
                        key={`${b.label}-${i}`}
                        className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[var(--surface-2)]/55 text-[12.5px]"
                      >
                        <span className="font-semibold text-[var(--text)]">{b.label}</span>
                        <div className="flex items-center gap-1.5">
                          <span className="px-1.5 py-0.5 rounded text-[11px] font-medium bg-[var(--surface)] border border-[var(--border)] text-[var(--text-secondary)] tabular-nums">
                            {b.floor}
                          </span>
                          <span className="text-[12px] text-[var(--text)]">{b.type}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Amenities — 1 Full-Length Row */}
          <div className="border-t border-[var(--border)] p-4 space-y-2">
            <div className="flex items-center gap-1.5 text-[11.5px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
              <Sparkles className="w-3.5 h-3.5 text-indigo-500" />
              <span>Amenities</span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-5 xl:grid-cols-10 gap-1.5">
              {equipmentPairs.map(([label, val]) => (
                <div
                  key={label}
                  className="px-2.5 py-1.5 rounded-lg bg-[var(--surface-2)]/55 min-w-0"
                  title={`${label}: ${val}`}
                >
                  <div className="text-[10.5px] font-medium text-[var(--text-secondary)] truncate" title={label}>
                    {label}
                  </div>
                  <div
                    className={`text-[12.5px] font-semibold truncate ${
                      val === 'NA' ? 'text-[var(--text-secondary)]/60' : 'text-[var(--text)]'
                    }`}
                    title={val}
                  >
                    {val}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      ) : (
        /* Structured Editor Drawer */
        <div className="p-3.5 space-y-4 bg-[var(--surface)]">
          {/* Building & Core Specs — compact fit-to-content */}
          <div className="flex flex-wrap items-end gap-2">
            <label className="space-y-1 w-[112px]">
              <span className="text-[11px] font-medium text-[var(--text-secondary)]">Type</span>
              <select
                value={draft.unitType}
                onChange={(e) => setDraft((d) => ({ ...d, unitType: e.target.value as UnitType }))}
                className="apple-input w-full h-8 px-1.5 text-[12.5px]"
              >
                {UNIT_TYPES.map((o) => (
                  <option key={o} value={o}>{o}</option>
                ))}
              </select>
            </label>
            <label className="space-y-1 w-[62px]">
              <span className="text-[11px] font-medium text-[var(--text-secondary)]">Floors</span>
              <input
                type="number"
                min={1}
                max={20}
                placeholder="NA"
                value={draft.floors ?? ''}
                onChange={(e) => setDraft((d) => ({ ...d, floors: e.target.value === '' ? null : Number(e.target.value) }))}
                className="apple-input w-full h-8 px-1.5 text-[12.5px]"
              />
            </label>
            <label className="space-y-1 w-[74px]">
              <span className="text-[11px] font-medium text-[var(--text-secondary)]">Unit Floor</span>
              <select
                value={draft.unitFloor}
                onChange={(e) => setDraft((d) => ({ ...d, unitFloor: e.target.value as FloorLevel }))}
                className="apple-input w-full h-8 px-1.5 text-[12.5px]"
              >
                {FLOOR_LEVELS.map((o) => (
                  <option key={o} value={o}>{o}</option>
                ))}
              </select>
            </label>
            <label className="space-y-1 w-[96px]">
              <span className="text-[11px] font-medium text-[var(--text-secondary)]">Access</span>
              <select
                value={draft.access}
                onChange={(e) => setDraft((d) => ({ ...d, access: e.target.value as AccessType }))}
                className="apple-input w-full h-8 px-1.5 text-[12.5px]"
              >
                {ACCESS_TYPES.map((o) => (
                  <option key={o} value={o}>{o}</option>
                ))}
              </select>
            </label>
            <label className="space-y-1 w-[74px]">
              <span className="text-[11px] font-medium text-[var(--text-secondary)]">Area (m²)</span>
              <input
                type="number"
                step="0.1"
                placeholder="NA"
                value={draft.areaSqm ?? ''}
                onChange={(e) => setDraft((d) => ({ ...d, areaSqm: e.target.value === '' ? null : Number(e.target.value) }))}
                className="apple-input w-full h-8 px-1.5 text-[12.5px]"
              />
            </label>
            <label className="space-y-1 w-[76px]">
              <span className="text-[11px] font-medium text-[var(--text-secondary)]">Max Guests</span>
              <input
                type="number"
                min={1}
                max={40}
                placeholder="NA"
                value={draft.maxGuests ?? ''}
                onChange={(e) => setDraft((d) => ({ ...d, maxGuests: e.target.value === '' ? null : Number(e.target.value) }))}
                className="apple-input w-full h-8 px-1.5 text-[12.5px]"
              />
            </label>
          </div>

          {/* Bedroom-by-Bedroom Config — compact, 2 per row when >=700px */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[12px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                Bedrooms ({draft.bedrooms.length})
              </span>
              <button
                type="button"
                onClick={() =>
                  setDraft((d) => ({
                    ...d,
                    bedrooms: [
                      ...d.bedrooms,
                      {
                        name: `BR${d.bedrooms.length + 1}`,
                        floor: d.unitFloor !== 'NA' ? d.unitFloor : 'NA',
                        doubles: 0,
                        singles: 0,
                        sofaBeds: 0,
                        bunkBeds: 0,
                        note: '',
                      },
                    ],
                  }))
                }
                className="apple-btn !min-h-[28px] h-7 px-2.5 text-[12px]"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add Bedroom</span>
              </button>
            </div>
            {draft.bedrooms.length > 0 && (
              <div className="grid grid-cols-1 min-[700px]:grid-cols-2 gap-2">
                {draft.bedrooms.map((b, idx) => (
                  <div
                    key={idx}
                    className="space-y-1.5 p-2 rounded-xl bg-[var(--surface-2)]/50 border border-[var(--border)]"
                  >
                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        value={b.name}
                        onChange={(e) => updateBedroom(idx, { name: e.target.value })}
                        placeholder="BR1"
                        className="apple-input h-7 px-1.5 text-[12px] w-[72px] shrink-0"
                      />
                      <select
                        value={b.floor}
                        onChange={(e) => updateBedroom(idx, { floor: e.target.value as FloorLevel })}
                        className="apple-input h-7 px-1 text-[12px] w-[58px] shrink-0"
                      >
                        {FLOOR_LEVELS.map((f) => (
                          <option key={f} value={f}>{f}</option>
                        ))}
                      </select>
                      <input
                        type="text"
                        value={b.note}
                        onChange={(e) => updateBedroom(idx, { note: e.target.value })}
                        placeholder="Note"
                        className="apple-input h-7 px-1.5 text-[12px] flex-1 min-w-[60px]"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          setDraft((d) => ({ ...d, bedrooms: d.bedrooms.filter((_, i) => i !== idx) }))
                        }
                        className="p-1 rounded-lg text-[var(--danger)] hover:bg-[var(--danger-soft)] cursor-pointer shrink-0"
                        aria-label="Remove bedroom"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <label className="inline-flex items-center gap-1 text-[11px] text-[var(--text-secondary)]" title="Double beds">
                        <span>D</span>
                        <input
                          type="number"
                          min={0}
                          max={12}
                          placeholder="0"
                          value={b.doubles === 0 ? '' : b.doubles}
                          onFocus={(e) => e.currentTarget.select()}
                          onChange={(e) => {
                            const raw = e.target.value.replace(/^0+(?=\d)/, '');
                            updateBedroom(idx, { doubles: raw === '' ? 0 : Math.max(0, Math.min(12, Number(raw) || 0)) });
                          }}
                          className="apple-input w-[44px] h-7 px-1.5 text-[12px] text-center"
                        />
                      </label>
                      <label className="inline-flex items-center gap-1 text-[11px] text-[var(--text-secondary)]" title="Single beds">
                        <span>S</span>
                        <input
                          type="number"
                          min={0}
                          max={12}
                          placeholder="0"
                          value={b.singles === 0 ? '' : b.singles}
                          onFocus={(e) => e.currentTarget.select()}
                          onChange={(e) => {
                            const raw = e.target.value.replace(/^0+(?=\d)/, '');
                            updateBedroom(idx, { singles: raw === '' ? 0 : Math.max(0, Math.min(12, Number(raw) || 0)) });
                          }}
                          className="apple-input w-[44px] h-7 px-1.5 text-[12px] text-center"
                        />
                      </label>
                      <label className="inline-flex items-center gap-1 text-[11px] text-[var(--text-secondary)]" title="Sofa beds">
                        <span>Sofa</span>
                        <input
                          type="number"
                          min={0}
                          max={8}
                          placeholder="0"
                          value={b.sofaBeds === 0 ? '' : b.sofaBeds}
                          onFocus={(e) => e.currentTarget.select()}
                          onChange={(e) => {
                            const raw = e.target.value.replace(/^0+(?=\d)/, '');
                            updateBedroom(idx, { sofaBeds: raw === '' ? 0 : Math.max(0, Math.min(8, Number(raw) || 0)) });
                          }}
                          className="apple-input w-[44px] h-7 px-1.5 text-[12px] text-center"
                        />
                      </label>
                      <label className="inline-flex items-center gap-1 text-[11px] text-[var(--text-secondary)]" title="Bunk beds">
                        <span>Bunk</span>
                        <input
                          type="number"
                          min={0}
                          max={12}
                          placeholder="0"
                          value={b.bunkBeds === 0 ? '' : b.bunkBeds}
                          onFocus={(e) => e.currentTarget.select()}
                          onChange={(e) => {
                            const raw = e.target.value.replace(/^0+(?=\d)/, '');
                            updateBedroom(idx, { bunkBeds: raw === '' ? 0 : Math.max(0, Math.min(12, Number(raw) || 0)) });
                          }}
                          className="apple-input w-[44px] h-7 px-1.5 text-[12px] text-center"
                        />
                      </label>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Toilets & Baths — side-by-side from 640px, fit-to-content rows */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {/* Toilets */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[12px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                  Toilets ({draft.toilets.length})
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setDraft((d) => ({
                      ...d,
                      toilets: [
                        ...d.toilets,
                        {
                          label: `Toilet ${d.toilets.length + 1}`,
                          floor: d.unitFloor !== 'NA' ? d.unitFloor : 'NA',
                          washlet: 'NA',
                        },
                      ],
                    }))
                  }
                  className="apple-btn !min-h-[26px] h-6 px-2 text-[11.5px]"
                >
                  <Plus className="w-3 h-3" />
                  <span>Add Toilet</span>
                </button>
              </div>
              <div className="space-y-1.5">
                {draft.toilets.map((t, idx) => (
                  <div
                    key={idx}
                    className="flex items-center gap-1.5 p-1.5 rounded-xl bg-[var(--surface-2)]/50 border border-[var(--border)] w-fit max-w-full"
                  >
                    <input
                      type="text"
                      value={t.label}
                      onChange={(e) => updateToilet(idx, { label: e.target.value })}
                      className="apple-input h-7 px-2 text-[12px] w-[96px]"
                    />
                    <select
                      value={t.floor}
                      onChange={(e) => updateToilet(idx, { floor: e.target.value as FloorLevel })}
                      className="apple-input h-7 px-1 text-[12px] w-[58px]"
                    >
                      {FLOOR_LEVELS.map((f) => (
                        <option key={f} value={f}>{f}</option>
                      ))}
                    </select>
                    <select
                      value={t.washlet}
                      onChange={(e) => updateToilet(idx, { washlet: e.target.value as YesNoNa })}
                      className="apple-input h-7 px-1 text-[12px] w-[82px]"
                      title="Washlet"
                    >
                      {YES_NO_NA.map((o) => (
                        <option key={o} value={o}>W: {o}</option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => setDraft((d) => ({ ...d, toilets: d.toilets.filter((_, i) => i !== idx) }))}
                      className="p-1 rounded-lg text-[var(--danger)] hover:bg-[var(--danger-soft)] cursor-pointer shrink-0"
                      aria-label="Remove toilet"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            </div>

            {/* Baths */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[12px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                  Baths & Showers ({draft.baths.length})
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setDraft((d) => ({
                      ...d,
                      baths: [
                        ...d.baths,
                        {
                          label: `Bath ${d.baths.length + 1}`,
                          floor: d.unitFloor !== 'NA' ? d.unitFloor : 'NA',
                          type: 'Tub + Shower',
                          barrierFree: 'NA',
                        },
                      ],
                    }))
                  }
                  className="apple-btn !min-h-[26px] h-6 px-2 text-[11.5px]"
                >
                  <Plus className="w-3 h-3" />
                  <span>Add Bath</span>
                </button>
              </div>
              <div className="space-y-1.5">
                {draft.baths.map((b, idx) => (
                  <div
                    key={idx}
                    className="flex items-center gap-1.5 p-1.5 rounded-xl bg-[var(--surface-2)]/50 border border-[var(--border)] w-fit max-w-full"
                  >
                    <input
                      type="text"
                      value={b.label}
                      onChange={(e) => updateBath(idx, { label: e.target.value })}
                      className="apple-input h-7 px-2 text-[12px] w-[96px]"
                    />
                    <select
                      value={b.floor}
                      onChange={(e) => updateBath(idx, { floor: e.target.value as FloorLevel })}
                      className="apple-input h-7 px-1 text-[12px] w-[58px]"
                    >
                      {FLOOR_LEVELS.map((f) => (
                        <option key={f} value={f}>{f}</option>
                      ))}
                    </select>
                    <select
                      value={b.type}
                      onChange={(e) => updateBath(idx, { type: e.target.value as BathType })}
                      className="apple-input h-7 px-1 text-[12px] w-[114px]"
                    >
                      {BATH_TYPES.map((o) => (
                        <option key={o} value={o}>{o}</option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => setDraft((d) => ({ ...d, baths: d.baths.filter((_, i) => i !== idx) }))}
                      className="p-1 rounded-lg text-[var(--danger)] hover:bg-[var(--danger-soft)] cursor-pointer shrink-0"
                      aria-label="Remove bath"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Amenities — 1 Full-Length Row from 860px */}
          <div className="space-y-1.5">
            <span className="text-[12px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
              Amenities
            </span>
            <div className="grid grid-cols-2 sm:grid-cols-5 min-[860px]:grid-cols-10 gap-1.5">
              <label className="space-y-1">
                <span className="text-[11px] font-medium text-[var(--text-secondary)]">Kitchen</span>
                <select
                  value={draft.kitchen}
                  onChange={(e) => setDraft((d) => ({ ...d, kitchen: e.target.value as KitchenType }))}
                  className="apple-input w-full h-7 px-1 text-[12px]"
                >
                  {KITCHEN_TYPES.map((o) => (
                    <option key={o} value={o}>{o}</option>
                  ))}
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-[11px] font-medium text-[var(--text-secondary)]">Laundry</span>
                <select
                  value={draft.laundry}
                  onChange={(e) => setDraft((d) => ({ ...d, laundry: e.target.value as LaundryType }))}
                  className="apple-input w-full h-7 px-1 text-[12px]"
                >
                  {LAUNDRY_TYPES.map((o) => (
                    <option key={o} value={o}>{o}</option>
                  ))}
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-[11px] font-medium text-[var(--text-secondary)]">AC</span>
                <input
                  type="text"
                  value={draft.ac}
                  onChange={(e) => setDraft((d) => ({ ...d, ac: e.target.value }))}
                  className="apple-input w-full h-7 px-1.5 text-[12px]"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[11px] font-medium text-[var(--text-secondary)]">Heating</span>
                <input
                  type="text"
                  value={draft.heating}
                  onChange={(e) => setDraft((d) => ({ ...d, heating: e.target.value }))}
                  className="apple-input w-full h-7 px-1.5 text-[12px]"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[11px] font-medium text-[var(--text-secondary)]">TVs</span>
                <input
                  type="number"
                  min={0}
                  max={20}
                  placeholder="NA"
                  value={draft.tvCount ?? ''}
                  onChange={(e) => setDraft((d) => ({ ...d, tvCount: e.target.value === '' ? null : Number(e.target.value) }))}
                  className="apple-input w-full h-7 px-1.5 text-[12px]"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[11px] font-medium text-[var(--text-secondary)]">Parking</span>
                <input
                  type="text"
                  value={draft.parkingSpaces}
                  onChange={(e) => setDraft((d) => ({ ...d, parkingSpaces: e.target.value }))}
                  className="apple-input w-full h-7 px-1.5 text-[12px]"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[11px] font-medium text-[var(--text-secondary)]">Ski Storage</span>
                <select
                  value={draft.skiStorage}
                  onChange={(e) => setDraft((d) => ({ ...d, skiStorage: e.target.value as YesNoNa }))}
                  className="apple-input w-full h-7 px-1 text-[12px]"
                >
                  {YES_NO_NA.map((o) => (
                    <option key={o} value={o}>{o}</option>
                  ))}
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-[11px] font-medium text-[var(--text-secondary)]">Smoking</span>
                <select
                  value={draft.smoking}
                  onChange={(e) => setDraft((d) => ({ ...d, smoking: e.target.value as YesNoNa }))}
                  className="apple-input w-full h-7 px-1 text-[12px]"
                >
                  {YES_NO_NA.map((o) => (
                    <option key={o} value={o}>{o}</option>
                  ))}
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-[11px] font-medium text-[var(--text-secondary)]">Pets</span>
                <select
                  value={draft.pets}
                  onChange={(e) => setDraft((d) => ({ ...d, pets: e.target.value as YesNoNa }))}
                  className="apple-input w-full h-7 px-1 text-[12px]"
                >
                  {YES_NO_NA.map((o) => (
                    <option key={o} value={o}>{o}</option>
                  ))}
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-[11px] font-medium text-[var(--text-secondary)]">Baby Cot</span>
                <select
                  value={draft.babyCot}
                  onChange={(e) => setDraft((d) => ({ ...d, babyCot: e.target.value as BabyCotOption }))}
                  className="apple-input w-full h-7 px-1 text-[12px]"
                >
                  {BABY_COT_OPTIONS.map((o) => (
                    <option key={o} value={o}>{o}</option>
                  ))}
                </select>
              </label>
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--border)]">
            <button
              type="button"
              onClick={() => setEditing(false)}
              className="apple-btn !min-h-[34px] text-[13px]"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={handleSave}
              className="apple-btn apple-btn-primary !min-h-[34px] text-[13px]"
            >
              <Save className="w-3.5 h-3.5" />
              <span>Save Specs</span>
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
