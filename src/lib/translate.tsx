import { createContext, useContext, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { Lang } from './i18n';
import { useLang } from './LangContext';
import { Icon } from '../components/Icons';

/**
 * Translating free text (life stories, details, document titles, research notes) into the viewer's
 * language with the browser's built-in, on-device Translator API (Chrome 138+ on a computer):
 * https://developer.chrome.com/docs/ai/translator-api
 * Nothing is sent anywhere. In a browser without it, everything simply shows as written.
 * Names and places are never passed here. Translations are only shown, never saved.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
type Avail = 'unavailable' | 'downloadable' | 'downloading' | 'available';
const api = (): { Translator?: any; LanguageDetector?: any } => (typeof self === 'undefined' ? {} : (self as any));
export const translationSupported = () => Boolean(api().Translator);

/** what we know about one text in one target language */
export type TrState =
  | { kind: 'wait' }              // still working it out
  | { kind: 'same' }              // already in the viewer's language, or language unknown: show as written
  | { kind: 'download'; from?: string } // a translation model has to be downloaded first (needs a click)
  | { kind: 'done'; from: string; text: string };

// languages told apart by their letters alone; Latin-letter text needs the language detector
const SCRIPTS: [RegExp, string][] = [[/[֐-׿]/, 'he'], [/[؀-ۿ]/, 'ar'], [/[Ѐ-ӿ]/, 'ru'], [/[Ͱ-Ͽ]/, 'el']];
const norm = (code: string) => (code === 'iw' ? 'he' : code.split('-')[0]);

class Engine {
  private states = new Map<string, TrState>();
  private listeners = new Set<() => void>();
  private translators = new Map<string, Promise<any>>();
  private queues = new Map<string, Promise<unknown>>();
  private detector: Promise<any> | null = null;
  /** texts waiting for a download: key -> text */
  private waiting = new Map<string, { text: string; target: string }>();
  private needPairs = new Set<string>();
  private needDetector = false;
  version = 0;
  /** 0-100 while models download after the click, else null */
  progress: number | null = null;

  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };
  private bump() { this.version++; this.listeners.forEach((f) => f()); }
  private set(key: string, s: TrState) { this.states.set(key, s); this.bump(); }

  get downloadNeeded() { return this.needPairs.size > 0 || this.needDetector; }

  state(text: string, target: string): TrState {
    const key = `${target}\u0001${text}`;
    const s = this.states.get(key);
    if (s) return s;
    const wait: TrState = { kind: 'wait' };
    this.states.set(key, wait);
    void this.work(key, text, target).catch(() => this.set(key, { kind: 'same' }));
    return wait;
  }

  private async detect(text: string): Promise<string | null | 'download'> {
    for (const [re, code] of SCRIPTS) if (re.test(text)) return code;
    if (!/[A-Za-z]/.test(text)) return null;
    const { LanguageDetector } = api();
    if (!LanguageDetector) return null;
    if (!this.detector) {
      const a: Avail = await LanguageDetector.availability();
      if (a === 'unavailable') return null;
      if (a !== 'available') { this.needDetector = true; return 'download'; }
      this.detector = LanguageDetector.create();
    }
    const found: { detectedLanguage: string; confidence: number }[] = await (await this.detector).detect(text);
    const top = found.find((r) => r.detectedLanguage !== 'und');
    // short texts are easy to misread: only trust a clear answer
    const needed = text.length < 25 ? 0.75 : 0.5;
    return top && top.confidence >= needed ? norm(top.detectedLanguage) : null;
  }

  private async work(key: string, text: string, target: string) {
    const from = await this.detect(text);
    if (from === 'download') { this.waiting.set(key, { text, target }); return this.set(key, { kind: 'download' }); }
    if (!from || from === target) return this.set(key, { kind: 'same' });
    const pair = `${from}>${target}`;
    if (!this.translators.has(pair)) {
      const a: Avail = await api().Translator.availability({ sourceLanguage: from, targetLanguage: target });
      if (a === 'unavailable') return this.set(key, { kind: 'same' });
      if (a !== 'available') {
        this.needPairs.add(pair);
        this.waiting.set(key, { text, target });
        return this.set(key, { kind: 'download', from });
      }
      this.translators.set(pair, api().Translator.create({ sourceLanguage: from, targetLanguage: target }));
    }
    const tr = await this.translators.get(pair)!;
    // one text at a time per model
    const prev = this.queues.get(pair) ?? Promise.resolve();
    const run = prev.then(() => tr.translate(text) as Promise<string>);
    this.queues.set(pair, run.catch(() => undefined));
    const out = (await run).trim();
    this.set(key, out && out !== text.trim() ? { kind: 'done', from, text: out } : { kind: 'same' });
  }

  /** Must run straight from a click: the browser only downloads models after the user asks. */
  download() {
    const { Translator, LanguageDetector } = api();
    if (!Translator) return;
    // every create() is called right here, inside the click, before anything is awaited
    const jobs: { promise: Promise<unknown>; forget: () => void }[] = [];
    const loaded: number[] = [];
    const monitor = (i: number) => (m: any) => m.addEventListener('downloadprogress', (e: any) => {
      loaded[i] = e.loaded ?? 0; // 0..1
      this.progress = Math.round((100 * loaded.reduce((a, b) => a + (b || 0), 0)) / Math.max(1, jobs.length));
      this.bump();
    });
    if (this.needDetector && LanguageDetector) {
      const p = LanguageDetector.create({ monitor: monitor(jobs.length) });
      this.detector = p;
      jobs.push({ promise: p, forget: () => { if (this.detector === p) this.detector = null; } });
    }
    for (const pair of this.needPairs) {
      const [sourceLanguage, targetLanguage] = pair.split('>');
      const p = Translator.create({ sourceLanguage, targetLanguage, monitor: monitor(jobs.length) });
      this.translators.set(pair, p);
      jobs.push({ promise: p, forget: () => { if (this.translators.get(pair) === p) this.translators.delete(pair); } });
    }
    this.needPairs.clear();
    this.needDetector = false;
    this.progress = 0;
    this.bump();
    void Promise.allSettled(jobs.map((j) => j.promise)).then((res) => {
      // a model that failed to load is forgotten, so it is offered again
      res.forEach((r, i) => { if (r.status === 'rejected') jobs[i].forget(); });
      this.progress = null;
      // work out again everything that was waiting (a pair found only after detection is offered the same way)
      for (const key of this.waiting.keys()) this.states.delete(key);
      this.waiting.clear();
      this.bump();
    });
  }
}

const engine = new Engine();

// ---- React side ----

interface TrCtx {
  /** the "translate content automatically" setting is on and the browser can translate */
  enabled: boolean;
  allOriginal: boolean;
  setAllOriginal: (v: boolean) => void;
}
const TranslateContext = createContext<TrCtx>({ enabled: false, allOriginal: false, setAllOriginal: () => undefined });

export function TranslateProvider({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  const [allOriginal, setAllOriginal] = useState(false);
  return <TranslateContext.Provider value={{ enabled: enabled && translationSupported(), allOriginal, setAllOriginal }}>{children}</TranslateContext.Provider>;
}

const useEngine = () => useSyncExternalStore(engine.subscribe, () => engine.version);

/** How `text` should be shown to this viewer right now. */
export function useTranslated(text: string | undefined): TrState {
  const { lang } = useLang();
  const { enabled } = useContext(TranslateContext);
  useEngine();
  if (!enabled || !text?.trim()) return { kind: 'same' };
  return engine.state(text, lang);
}

const languageName = (code: string, lang: Lang) => {
  try { return new Intl.DisplayNames([lang], { type: 'language' }).of(code) ?? code; } catch { return code; }
};

/**
 * Free text shown translated when it was written in another language.
 * mark "line": a line under it (translated from … · show original); "icon": a small icon that toggles it.
 */
export function TrText({ text, mark = 'icon' }: { text: string; mark?: 'line' | 'icon' | 'none' }) {
  const { lang, t } = useLang();
  const { allOriginal } = useContext(TranslateContext);
  const st = useTranslated(text);
  const [orig, setOrig] = useState(false);
  if (st.kind !== 'done') return <>{text}</>;
  const showTr = !orig && !allOriginal;
  const from = languageName(st.from, lang);
  const body = <span dir="auto" lang={showTr ? lang : st.from}>{showTr ? st.text : text}</span>;
  if (mark === 'none') return body;
  if (mark === 'icon') {
    return (
      <>
        {body}
        {!allOriginal && (
          <button type="button" className={`tr-icon${showTr ? '' : ' off'}`} onClick={(e) => { e.stopPropagation(); setOrig(!orig); }}
            title={showTr ? `${t('trFrom', { lang: from })} · ${t('trShowOriginal')}` : t('trShowTranslation')} aria-label={showTr ? t('trShowOriginal') : t('trShowTranslation')}>
            <Icon name="globe" size={15} />
          </button>
        )}
      </>
    );
  }
  return (
    <>
      {body}
      {!allOriginal && (
        <span className="tr-mark">
          <Icon name="globe" size={15} />
          <span>{showTr ? t('trFrom', { lang: from }) : t('trOriginalIn', { lang: from })}</span>
          <span aria-hidden="true">·</span>
          <button type="button" className="link-btn" onClick={() => setOrig(!orig)}>{showTr ? t('trShowOriginal') : t('trShowTranslation')}</button>
        </span>
      )}
    </>
  );
}

/** A translation shown under text that must stay as written (a quote from a source). */
export function TrBelow({ text }: { text: string }) {
  const { lang, t } = useLang();
  const { allOriginal } = useContext(TranslateContext);
  const st = useTranslated(text);
  if (st.kind !== 'done' || allOriginal) return null;
  return (
    <span className="tr-below" title={t('trFrom', { lang: languageName(st.from, lang) })}>
      <Icon name="globe" size={15} /> {t('trTranslation')} <span dir="auto" lang={lang}>{st.text}</span>
    </span>
  );
}

/**
 * The line at the top of a panel: offers the one-time download, shows its progress, or says some of
 * `texts` were translated with "show all original".
 */
export function TranslateBar({ texts = [] }: { texts?: (string | undefined)[] }) {
  const { lang, t } = useLang();
  const { enabled, allOriginal, setAllOriginal } = useContext(TranslateContext);
  useEngine();
  if (!enabled) return null;
  const states = texts.filter((x): x is string => Boolean(x?.trim())).map((x) => engine.state(x, lang));
  if (engine.progress !== null) {
    return (
      <div className="tr-bar offer">
        <Icon name="globe" size={18} /><span>{t('trDownloading')}</span>
        <span className="tr-progress"><i style={{ width: `${engine.progress}%` }} /></span>
      </div>
    );
  }
  if (engine.downloadNeeded && (states.some((s) => s.kind === 'download') || !texts.length)) {
    return (
      <div className="tr-bar offer">
        <Icon name="globe" size={18} /><span>{t('trOffer')}</span>
        <button type="button" className="btn primary small" onClick={() => engine.download()}>{t('trOfferBtn', { lang: languageName(lang, lang) })}</button>
      </div>
    );
  }
  if (!states.some((s) => s.kind === 'done')) return null;
  return (
    <div className="tr-bar">
      <Icon name="globe" size={16} />
      <span>{allOriginal ? t('trShowingOriginal') : t('trSome')}</span>
      <button type="button" className="link-btn" onClick={() => setAllOriginal(!allOriginal)}>{allOriginal ? t('trShowTranslated') : t('trAllOriginal')}</button>
    </div>
  );
}
