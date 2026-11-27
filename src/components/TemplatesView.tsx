'use client';

import { RotateCcw, Save } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { t } from '@/lib/i18n';
import {
  MESSAGE_LANGS,
  TEMPLATE_KEYS,
  type MessageLang,
  type TemplateKey,
  type TemplateRecord,
  type UiLang,
  type UserSessionInfo,
} from '@/lib/types';

interface SimpleProperty {
  id: number;
  code: string;
  name_en: string;
  name_ja: string;
  region: string;
}

const VARIABLE_CHIPS = [
  '{{guest_first}}',
  '{{property_name}}',
  '{{property_name_ja}}',
  '{{checkin_date}}',
  '{{checkout_date}}',
  '{{checkin_time}}',
  '{{checkout_time}}',
  '{{nights}}',
  '{{luggage_from}}',
];

export function TemplatesView({
  user,
  lang,
  sseTick,
}: {
  user: UserSessionInfo;
  lang: UiLang;
  sseTick: number;
}) {
  const [properties, setProperties] = useState<SimpleProperty[]>([]);
  const [templates, setTemplates] = useState<TemplateRecord[]>([]);
  const [scope, setScope] = useState<'global' | number>(user.role === 'owner' ? 'global' : 0);
  const [selectedKey, setSelectedKey] = useState<TemplateKey>('Chk_In');
  const [selectedLang, setSelectedLang] = useState<MessageLang>('en');
  const [timingRule, setTimingRule] = useState('Manual');
  const [body, setBody] = useState('');
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');

  const loadData = useCallback(async () => {
    const res = await fetch('/api/templates');
    if (!res.ok) return;
    const data = (await res.json()) as {
      properties: SimpleProperty[];
      templates: TemplateRecord[];
    };
    setProperties(data.properties);
    setTemplates(data.templates);
    if (user.role !== 'owner' && scope === 0 && data.properties.length > 0) {
      setScope(data.properties[0].id);
    }
  }, [scope, user.role]);

  useEffect(() => {
    loadData();
  }, [loadData, sseTick]);

  const overrideCounts = useMemo(() => {
    const counts = new Map<number, number>();
    for (const tpl of templates) {
      if (tpl.scope === 'property' && tpl.property_id) {
        counts.set(tpl.property_id, (counts.get(tpl.property_id) || 0) + 1);
      }
    }
    return counts;
  }, [templates]);

  const activeResolution = useMemo(() => {
    const globalMatch = templates.find(
      (x) => x.scope === 'global' && x.template_key === selectedKey && x.language === selectedLang
    );
    if (scope === 'global') {
      return { exact: globalMatch ?? null, inherited: null, isOverride: false };
    }
    const propMatch = templates.find(
      (x) => x.scope === 'property' && x.property_id === scope && x.template_key === selectedKey && x.language === selectedLang
    );
    return {
      exact: propMatch ?? null,
      inherited: globalMatch ?? null,
      isOverride: Boolean(propMatch),
    };
  }, [templates, scope, selectedKey, selectedLang]);

  useEffect(() => {
    const source = activeResolution.exact || activeResolution.inherited;
    setBody(source?.body || '');
    setTimingRule(source?.timing_rule || 'Manual');
  }, [activeResolution]);

  async function handleSave() {
    setSaving(true);
    setNotice('');
    try {
      const res = await fetch('/api/templates', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scope: scope === 'global' ? 'global' : 'property',
          propertyId: scope === 'global' ? null : scope,
          templateKey: selectedKey,
          language: selectedLang,
          timingRule,
          body,
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setNotice(data.error || 'Save failed');
        return;
      }
      await loadData();
      setNotice(
        scope === 'global'
          ? 'Saved Global Default'
          : 'Saved Property Override'
      );
    } finally {
      setSaving(false);
    }
  }

  async function handleRevert() {
    if (scope === 'global') return;
    setSaving(true);
    try {
      await fetch(
        `/api/templates?propertyId=${scope}&templateKey=${selectedKey}&language=${selectedLang}`,
        { method: 'DELETE' }
      );
      await loadData();
      setNotice('Reverted to Global Default');
    } finally {
      setSaving(false);
    }
  }

  const canEdit = scope !== 'global' || user.role === 'owner';

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
      <header className="px-6 py-4 border-b shrink-0" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
        <h1 className="text-lg font-semibold tracking-tight">{t(lang, 'templatesTitle')}</h1>
        <p className="text-xs mt-0.5" style={{ color: 'var(--text-secondary)' }}>
          {t(lang, 'templatesSubtitle')}
        </p>
      </header>

      <div className="flex-1 min-h-0 flex flex-col md:flex-row overflow-hidden">
        {/* Scope Rail (Global + Properties) */}
        <aside
          className="w-full md:w-60 shrink-0 border-b md:border-b-0 md:border-r overflow-y-auto p-3 space-y-1"
          style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
        >
          {user.role === 'owner' && (
            <button
              type="button"
              onClick={() => setScope('global')}
              className="w-full flex items-center justify-between px-3 py-2 rounded-lg text-xs font-medium cursor-pointer"
              style={{
                background: scope === 'global' ? 'var(--accent-soft)' : 'transparent',
                color: scope === 'global' ? 'var(--accent)' : 'var(--text)',
              }}
            >
              <span>{t(lang, 'globalDefaults')}</span>
              <span className="text-[11px] opacity-75">10</span>
            </button>
          )}
          <div className="px-3 pt-2 pb-1 text-[10px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-secondary)' }}>
            Properties
          </div>
          {properties.map((p) => {
            const active = scope === p.id;
            const count = overrideCounts.get(p.id) || 0;
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => setScope(p.id)}
                className="w-full flex items-center justify-between px-3 py-2 rounded-lg text-xs font-medium cursor-pointer"
                style={{
                  background: active ? 'var(--accent-soft)' : 'transparent',
                  color: active ? 'var(--accent)' : 'var(--text)',
                }}
              >
                <span className="truncate">{lang === 'ja' ? p.name_ja : p.name_en}</span>
                {count > 0 && (
                  <span
                    className="text-[10px] px-1.5 py-0.5 rounded-full"
                    style={{ background: 'var(--surface-2)', color: 'var(--text-secondary)' }}
                  >
                    {count}
                  </span>
                )}
              </button>
            );
          })}
        </aside>

        {/* Template Editor */}
        <section className="flex-1 overflow-y-auto p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={selectedKey}
                onChange={(e) => setSelectedKey(e.target.value as TemplateKey)}
                className="apple-input text-sm font-medium px-3 py-1.5"
              >
                {TEMPLATE_KEYS.map((k) => (
                  <option key={k} value={k}>
                    {k.replace('_', ' ')}
                  </option>
                ))}
              </select>

              <div className="flex rounded-lg p-0.5 border" style={{ borderColor: 'var(--border)', background: 'var(--surface-2)' }}>
                {MESSAGE_LANGS.map((code) => (
                  <button
                    key={code}
                    type="button"
                    onClick={() => setSelectedLang(code)}
                    className="px-2.5 py-1 text-xs rounded-md font-medium cursor-pointer"
                    style={{
                      background: selectedLang === code ? 'var(--surface)' : 'transparent',
                      color: selectedLang === code ? 'var(--text)' : 'var(--text-secondary)',
                    }}
                  >
                    {code}
                  </button>
                ))}
              </div>
            </div>

            {scope !== 'global' && (
              <div className="flex items-center gap-2">
                <span
                  className="text-xs px-2.5 py-1 rounded-full font-medium"
                  style={{
                    background: activeResolution.isOverride ? 'var(--accent-soft)' : 'var(--surface-2)',
                    color: activeResolution.isOverride ? 'var(--accent)' : 'var(--text-secondary)',
                  }}
                >
                  {activeResolution.isOverride ? t(lang, 'overrideActive') : t(lang, 'usingGlobal')}
                </span>
                {activeResolution.isOverride && (
                  <button type="button" onClick={handleRevert} disabled={saving} className="apple-btn text-xs">
                    <RotateCcw className="w-3.5 h-3.5" />
                    {t(lang, 'revertGlobal')}
                  </button>
                )}
              </div>
            )}
          </div>

          <div className="apple-card p-4 space-y-3">
            <div>
              <label className="block text-xs font-medium mb-1" style={{ color: 'var(--text-secondary)' }}>
                Timing / trigger note
              </label>
              <input
                type="text"
                value={timingRule}
                onChange={(e) => setTimingRule(e.target.value)}
                disabled={!canEdit}
                className="apple-input w-full px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-medium mb-1" style={{ color: 'var(--text-secondary)' }}>
                Message body
              </label>
              <textarea
                rows={10}
                value={body}
                onChange={(e) => setBody(e.target.value)}
                disabled={!canEdit}
                className="apple-input w-full p-3 text-sm leading-relaxed font-sans"
              />
            </div>

            <div className="flex flex-wrap gap-1.5">
              {VARIABLE_CHIPS.map((chip) => (
                <button
                  key={chip}
                  type="button"
                  disabled={!canEdit}
                  onClick={() => setBody((prev) => `${prev}${prev.endsWith(' ') || !prev ? '' : ' '}${chip}`)}
                  className="text-[11px] font-mono px-2 py-1 rounded border cursor-pointer"
                  style={{ borderColor: 'var(--border)', background: 'var(--surface-2)', color: 'var(--text-secondary)' }}
                >
                  {chip}
                </button>
              ))}
            </div>

            <div className="flex items-center justify-between pt-2">
              <span className="text-xs" style={{ color: 'var(--ok)' }}>
                {notice}
              </span>
              {canEdit && (
                <button type="button" onClick={handleSave} disabled={saving} className="apple-btn apple-btn-primary text-xs px-4">
                  <Save className="w-3.5 h-3.5" />
                  {scope === 'global'
                    ? t(lang, 'save')
                    : activeResolution.isOverride
                      ? t(lang, 'save')
                      : t(lang, 'createOverride')}
                </button>
              )}
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
