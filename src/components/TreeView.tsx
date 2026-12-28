import { useEffect, useMemo, useRef, useState } from 'react';
import { select } from 'd3-selection';
import { zoom, zoomIdentity, zoomTransform, type ZoomBehavior, type ZoomTransform } from 'd3-zoom';
import type { Side } from '../types';
import type { FamilyGraph } from '../lib/graph';
import type { RelationFinder } from '../lib/relation';
import { CARD_H, CARD_W, layoutTree } from '../lib/layout';
import { layoutExtended } from '../lib/joinLayout';
import { displayName, isRtl, lifeSpan, relationLabel } from '../lib/i18n';
import { useLang } from '../lib/LangContext';
import { Avatar } from './Avatar';
import { Icon } from './Icons';
import type { ConnectedPersonMeta } from '../lib/connectedTrees';

interface Props {
  graph: FamilyGraph;
  relations: RelationFinder | undefined;
  focusId: string;
  viewerId: string;
  selectedId?: string;
  side: Side;
  up: number;
  down: number;
  onSelect: (id: string) => void;
  /** the person panel covers part of the screen; keep the tree in the visible part */
  panelOpen: boolean;
  /** the whole tree from afar, nobody highlighted (guests) */
  overview?: boolean;
  /** research tree: pending suggestions per person, proposed (not yet approved) people, ends of the tree, faded cards */
  badges?: Record<string, number>;
  ghosts?: Set<string>;
  leaves?: Set<string>;
  dimmed?: Set<string>;
  /** "wide view": picking a person or opening the panel doesn't re-fit the tree; the picked card is only slid into sight */
  keepView?: boolean;
  /** wide view: the chain from the viewer to the picked person (shown and marked in gold) */
  chain?: string[];
  /** wide view: fade everyone not on the chain */
  dimOthers?: boolean;
  /** connected trees: metadata for merged deceased people from linked trees */
  connectedMeta?: Record<string, ConnectedPersonMeta>;
  /** connected trees: local shared-ancestor IDs bridging to another tree */
  bridgePersonIds?: Set<string>;
}

export function TreeView({
  graph, relations, focusId, viewerId, selectedId, side, up, down, onSelect, panelOpen, overview, badges, ghosts, leaves, dimmed, keepView, chain, dimOthers, connectedMeta, bridgePersonIds,
}: Props) {
  const { lang, t } = useLang();
  const rtl = isRtl(lang);
  const wrapRef = useRef<HTMLDivElement>(null);
  const zoomRef = useRef<ZoomBehavior<HTMLDivElement, unknown>>();
  const [transform, setTransform] = useState<ZoomTransform>(zoomIdentity);
  const [animating, setAnimating] = useState(false);
  const animTimer = useRef<number>();

  /** wide view with someone picked: their own tree opens next to the viewer's (null = the normal view) */
  const joinedWith = keepView && selectedId && selectedId !== focusId && graph.get(selectedId) ? selectedId : undefined;
  const chainKey = chain?.join('|');
  const layout = useMemo(() => {
    const opts = { up, down, side, rtl };
    const base = layoutTree(graph, focusId, opts);
    if (!joinedWith) return base;
    // their tree and the chain between you are added around yours, which stays where it is
    const ids = new Set(base.nodes.map((n) => n.id));
    const extra = [...layoutTree(graph, joinedWith, opts).nodes.map((n) => n.id), ...(chain ?? [])].filter((id) => !ids.has(id));
    if (!extra.length && !(chain && chain.length > 1)) return base;
    return layoutExtended(graph, base, extra, chain ?? []);
  }, [graph, focusId, up, down, side, rtl, joinedWith, chainKey]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const el = wrapRef.current!;
    const z = zoom<HTMLDivElement, unknown>()
      .scaleExtent([0.04, 2])
      .on('zoom', (e) => setTransform(e.transform));
    zoomRef.current = z;
    select(el).call(z).on('dblclick.zoom', null);
    return () => {
      select(el).on('.zoom', null);
    };
  }, []);

  /**
   * Fit the whole visible tree on screen. If it is too big to stay readable,
   * keep a readable scale and center on the focus person (always at 0,0) instead.
   */
  const fit = () => {
    const el = wrapRef.current;
    if (!el || !zoomRef.current || !layout.nodes.length) return;
    const xs = layout.nodes.map((n) => n.x);
    const ys = layout.nodes.map((n) => n.y);
    const minX = Math.min(...xs) - CARD_W / 2, maxX = Math.max(...xs) + CARD_W / 2;
    const minY = Math.min(...ys) - CARD_H / 2, maxY = Math.max(...ys) + CARD_H / 2;
    // the part of the screen not covered by the person panel
    const W = el.clientWidth, H = el.clientHeight;
    const mobile = W <= 720;
    const pad = mobile ? 16 : 40;
    // phone: the person sheet covers the bottom part (on a computer it sits beside the tree)
    const x0 = 0, x1 = W, y0 = 0;
    let y1 = H;
    if (panelOpen && mobile) {
      const sheet = document.querySelector('.sheet.peek')?.getBoundingClientRect();
      y1 = sheet ? Math.min(H, Math.max(H * 0.25, sheet.top - el.getBoundingClientRect().top)) : H * 0.42;
    }
    const w = x1 - x0, h = y1 - y0;
    // on a phone keep cards readable (the tree can be dragged) rather than shrinking it to fit;
    // a very tall tree (many generations) or the guests' overview is shown whole
    const rows = new Set(layout.nodes.map((n) => n.y)).size;
    // the joined view (two trees) may shrink a little more, so both stay in sight
    const minScale = overview || rows > 8 ? 0.04 : joinedWith ? (mobile ? 0.6 : 0.45) : mobile ? 0.8 : 0.6;
    const k = Math.min(1, (w - pad * 2) / (maxX - minX), (h - pad * 2) / (maxY - minY));
    let tf;
    if (k >= minScale) {
      tf = zoomIdentity.translate(x0 + w / 2 - ((minX + maxX) / 2) * k, y0 + h / 2 - ((minY + maxY) / 2) * k).scale(k);
    } else {
      // too big to fit: center on the focus person (always at 0,0), or in the joined view between the viewer and the picked person
      const picked = joinedWith ? layout.nodes.find((n) => n.id === joinedWith) : undefined;
      let [mx, my] = picked ? [picked.x / 2, picked.y / 2] : [0, 0];
      if (picked) {
        // where the whole picture fits, center it; where it doesn't, don't leave empty space at an edge
        const fitAxis = (m: number, lo: number, hi: number, size: number) => {
          const half = (size / 2 - pad) / minScale;
          return hi - lo <= half * 2 ? (lo + hi) / 2 : Math.min(Math.max(m, lo + half), hi - half);
        };
        mx = fitAxis(mx, minX, maxX, w);
        my = fitAxis(my, minY, maxY, h);
      }
      tf = zoomIdentity.translate(x0 + w / 2 - mx * minScale, y0 + h / 2 - my * minScale).scale(minScale);
    }
    // animate programmatic moves only (never while the user drags)
    setAnimating(true);
    window.clearTimeout(animTimer.current);
    animTimer.current = window.setTimeout(() => setAnimating(false), 500);
    select(el).call(zoomRef.current.transform, tf);
  };
  useEffect(() => { if (!keepView) fit(); }, [panelOpen]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!keepView) return fit();
    // wide view: picking someone also opens the panel; fit once the tree's area has its new size
    const id = window.setTimeout(() => fitRef.current(), 90);
    return () => window.clearTimeout(id);
  }, [layout, overview]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Wide view: move the tree (same zoom) just enough for the picked card to be on screen and not under the panel. */
  const reveal = () => {
    const el = wrapRef.current;
    const n = selectedId ? layout.nodes.find((x) => x.id === selectedId) : undefined;
    if (!el || !zoomRef.current || !n) return;
    const t = zoomTransform(el);
    const W = el.clientWidth, H = el.clientHeight;
    const mobile = W <= 720;
    const pad = mobile ? 12 : 24;
    // the phone sheet covers the lower part: measure where it starts
    const sheet = panelOpen && mobile ? document.querySelector('.sheet.peek')?.getBoundingClientRect() : undefined;
    const top = el.getBoundingClientRect().top;
    const bottom = panelOpen && mobile ? Math.min(H, sheet ? sheet.top - top : H * 0.42) : H;
    const sx = t.x + n.x * t.k, sy = t.y + n.y * t.k;
    const hw = (CARD_W / 2) * t.k + pad, hh = (CARD_H / 2) * t.k + pad;
    const dx = sx - hw < 0 ? hw - sx : sx + hw > W ? W - hw - sx : 0;
    const dy = sy - hh < 0 ? hh - sy : sy + hh > bottom ? bottom - hh - sy : 0;
    if (!dx && !dy) return;
    setAnimating(true);
    window.clearTimeout(animTimer.current);
    animTimer.current = window.setTimeout(() => setAnimating(false), 500);
    select(el).call(zoomRef.current.transform, zoomIdentity.translate(t.x + dx, t.y + dy).scale(t.k));
  };
  const revealRef = useRef(reveal);
  revealRef.current = reveal;
  useEffect(() => {
    if (!keepView) return;
    const id = window.setTimeout(() => revealRef.current(), 60); // after the panel has taken its place
    return () => window.clearTimeout(id);
  }, [keepView, selectedId, panelOpen]);

  // fit again when the tree's area changes size (window resized, a panel finished laying out)
  const fitRef = useRef(fit);
  fitRef.current = fit;
  const keepRef = useRef(keepView);
  keepRef.current = keepView;
  useEffect(() => {
    const el = wrapRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let last = `${el.clientWidth}x${el.clientHeight}`;
    let lastW = el.clientWidth, lastH = el.clientHeight;
    let frame = 0;
    const ro = new ResizeObserver(() => {
      const size = `${el.clientWidth}x${el.clientHeight}`;
      if (size === last) return;
      last = size;
      const dw = el.clientWidth - lastW, dh = el.clientHeight - lastH;
      lastW = el.clientWidth;
      lastH = el.clientHeight;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (!keepRef.current || !zoomRef.current) return fitRef.current();
        // wide view: keep what was in the middle in the middle, at the same zoom
        const t = zoomTransform(el);
        select(el).call(zoomRef.current.transform, zoomIdentity.translate(t.x + dw / 2, t.y + dh / 2).scale(t.k));
        revealRef.current();
      });
    });
    ro.observe(el);
    return () => { ro.disconnect(); cancelAnimationFrame(frame); };
  }, []);

  const zoomBy = (f: number) => wrapRef.current && zoomRef.current && select(wrapRef.current).call(zoomRef.current.scaleBy, f);

  return (
    <div className={`tree-wrap${overview ? ' overview' : ''}`} ref={wrapRef}>
      {/* far away the cards keep only a large name */}
      <div className={`tree-content${animating ? ' animating' : ''}${transform.k < 0.45 ? ' far' : ''}`} style={{ transform: `translate(${transform.x}px, ${transform.y}px) scale(${transform.k})` }}>
        <svg className="tree-links" width="1" height="1">
          {layout.links.map((l) => (
            <polyline
              key={l.key}
              className={`link link-${l.kind}${l.dashed ? ' dashed' : ''}${l.path ? ' path' : ''}${dimOthers && joinedWith && !l.path && chain && chain.length > 1 ? ' faded' : ''}`}
              points={l.points.map((p) => p.join(',')).join(' ')}
            />
          ))}
        </svg>
        {layout.nodes.map((n) => {
          const p = graph.people[n.id];
          if (!p) return null;
          const rel = relations?.get(n.id);
          const label = relationLabel(rel, lang);
          const classes = ['card', `role-${n.role}`, `sex-${p.sex}`];
          if (p.deceased) classes.push('deceased');
          if (n.id === selectedId) classes.push('selected');
          if (n.id === viewerId) classes.push('is-viewer');
          const ghost = ghosts?.has(n.id);
          if (ghost) classes.push('ghost');
          if (leaves?.has(n.id)) classes.push('leaf');
          if (dimmed?.has(n.id)) classes.push('dim');
          if (n.onChain) classes.push('on-chain');
          if (dimOthers && joinedWith && chain && chain.length > 1 && !n.onChain) classes.push('dim');
          const connInfo = connectedMeta?.[n.id];
          const isBridge = bridgePersonIds?.has(n.id);
          if (connInfo) classes.push('connected-remote');
          if (isBridge) classes.push('connected-bridge');
          const branch = ghost || badges ? 0 : graph.branchSize(n.id);
          const pending = badges?.[n.id] ?? 0;
          return (
            <button
              key={n.key}
              className={classes.join(' ')}
              style={{ width: CARD_W, height: CARD_H, transform: `translate(${n.x - CARD_W / 2}px, ${n.y - CARD_H / 2}px)` }}
              onClick={() => onSelect(n.id)}
              title={connInfo ? `${displayName(p, lang)} (${connInfo.treeName})` : displayName(p, lang)}
            >
              <Avatar person={p} size={46} />
              <span className="card-text">
                <span className="card-name">{displayName(p, lang)}</span>
                <span className="card-years">{lifeSpan(p, lang)}</span>
                {ghost ? <span className="card-rel ghost-tag">{t('ghostTag')}</span>
                  : connInfo ? <span className="card-rel conn-tag">{connInfo.treeName}</span>
                  : label && <span className={`card-rel${rel?.kind.k === 'self' ? ' me' : ''}`}>{label}</span>}
              </span>
              {isBridge && <span className="card-bridge-icon" title={t('connectLinkedBadge')}><Icon name="link" size={14} /></span>}
              {n.added && <span className="card-added" title={t('addedFromTree', { name: graph.get(joinedWith) ? displayName(graph.get(joinedWith)!, lang) : '' })}>+</span>}
              {pending > 0 && <span className="card-badge" aria-label={t('pendingForPerson', { n: String(pending) })}>{pending}</span>}
              {leaves?.has(n.id) && <span className="leaf-tag">{t('leafTag')}</span>}
              {branch > 0 && (
                <span className="card-branch" title={t('branchCount', { n: String(branch) })} aria-label={t('branchCount', { n: String(branch) })}>
                  {branch}
                </span>
              )}
            </button>
          );
        })}
      </div>
      <div className="zoom-buttons">
        <button onClick={() => zoomBy(1.25)} aria-label={t('zoomIn')}><Icon name="plus" /></button>
        <button onClick={() => zoomBy(0.8)} aria-label={t('zoomOut')}><Icon name="minus" /></button>
        <button onClick={fit} aria-label={t('fit')} title={t('fit')}><Icon name="fit" /></button>
      </div>
    </div>
  );
}
