import { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import type { Decision, DecisionRecord, FamilyData, Finding, Person, Side } from './types';
import { FamilyGraph } from './lib/graph';
import { RelationFinder } from './lib/relation';
import {
  addRelative, applyFinding, blankPerson, deletePerson, deleteUnion, updateUnion, upsertPerson, withSourceCopy,
  type RelativeKind, type UnionDetails,
} from './lib/ops';
import { applyChange, diffData, isEmptyChange } from './lib/diff';
import { LANGS, displayName, isRtl, relationLabel, translate, type Lang, type MsgKey } from './lib/i18n';
import { LangContext } from './lib/LangContext';
import { TranslateProvider, translationSupported } from './lib/translate';
import { initialLang, prefs } from './lib/prefs';
import { applyTheme, initialTheme, subscribeSystemTheme, type ThemeMode } from './lib/theme';
import {
  treeRoleToAppRole,
  type PendingUser,
  type Profile,
  type Role,
  type TreeConnectionEntry,
  type TreeInvite,
  type TreeMemberDetail,
  type TreeMembership,
  type LinkedTreeBranch,
} from './lib/supabase';
import { buildLocalDemoConnection, isConnectedPersonId, mergeLinkedBranches } from './lib/connectedTrees';
import { parseJoinCodeFromHash } from './lib/invites';
import {
  buildMemorialHash,
  loadLocalMemorials,
  parseMemorialHash,
  removeLocalMemorial,
  saveLocalMemorial,
  type TreeMemorialRecord,
} from './lib/memorial';
import { LocalStore } from './data/store';
import { cloudStore, type Suggestion } from './data/cloudStore';
import { DECISIONS_KEY, LOCAL_FINDINGS, SEED_DATA, localSavedData, localSavedDecisions } from './data/localSeed';
import { SAMPLE_FINDINGS, SAMPLE_HOME_ID, SAMPLE_TREE_DATA } from './data/sampleTree';
import type { CloudSession } from './components/AuthGate';
import { UnionForm } from './components/UnionForm';
import { TreeView } from './components/TreeView';
import { PersonPanel } from './components/PersonPanel';
import { PersonForm } from './components/PersonForm';
import { SearchBox } from './components/SearchBox';
import type { AdminTab } from './components/AdminPage';
import type { SettingsTab } from './components/SettingsModal';
import { NextStepBanner } from './components/NextStepBanner';
import { ALL_GENS, AccountMenu, FilterChips, NavBar, type NavItem } from './components/MobileChrome';
import { EventsBell, TodayStrip, useFamilyEvents } from './components/EventsBell';
import { ActiveAiCallsPill } from './components/ActiveAiCallsPill';
import { buildLocalDemoAiCalls, isActiveAiCallStatus, type AiCallLogEntry } from './lib/aiCallLogs';
import {
  MAP_KEYS, REVIEW_KEYS, RTREE_KEYS,
  flag, gens, hashParams, onHistoryMove, oneOf, pick, pushHash, recall, remember, setHash, showGens,
} from './lib/urlState';
import { PersonReview, personSuggestions } from './components/PersonReview';
import { useIsMobile } from './lib/useMobile';
import { Icon } from './components/Icons';
import { ReviewInfoContext, type ReviewInfo } from './lib/reviewInfo';

// Lazy-loaded heavy views and modals (Issue #41: route/view code splitting)
const MapView = lazy(() => import('./components/MapView').then((m) => ({ default: m.MapView })));
const ReviewPage = lazy(() => import('./components/ReviewPage').then((m) => ({ default: m.ReviewPage })));
const ResearchTree = lazy(() => import('./components/ResearchTree').then((m) => ({ default: m.ResearchTree })));
const AdminPage = lazy(() => import('./components/AdminPage').then((m) => ({ default: m.AdminPage })));
const AdminTools = lazy(() => import('./components/AdminPage').then((m) => ({ default: m.AdminTools })));
const ImportPanel = lazy(() => import('./components/AdminPage').then((m) => ({ default: m.ImportPanel })));
const SuggestionsList = lazy(() => import('./components/SuggestionsList').then((m) => ({ default: m.SuggestionsList })));
const UsersAdmin = lazy(() => import('./components/UsersAdmin').then((m) => ({ default: m.UsersAdmin })));
const FamilyInvites = lazy(() => import('./components/FamilyInvites').then((m) => ({ default: m.FamilyInvites })));
const SettingsModal = lazy(() => import('./components/SettingsModal').then((m) => ({ default: m.SettingsModal })));
const SystemAdminModal = lazy(() => import('./components/SystemAdminModal').then((m) => ({ default: m.SystemAdminModal })));
const ResearchRunnerModal = lazy(() => import('./components/ResearchRunnerModal').then((m) => ({ default: m.ResearchRunnerModal })));
const OnboardingWizard = lazy(() => import('./components/OnboardingWizard').then((m) => ({ default: m.OnboardingWizard })));
const DocumentsGallery = lazy(() => import('./components/Documents').then((m) => ({ default: m.DocumentsGallery })));
const ExportDialog = lazy(() => import('./components/ExportDialog').then((m) => ({ default: m.ExportDialog })));
const ConnectionsView = lazy(() => import('./components/ConnectionsView').then((m) => ({ default: m.ConnectionsView })));
const AiFileUploadView = lazy(() => import('./components/AiFileUploadView').then((m) => ({ default: m.AiFileUploadView })));
const MemorialPage = lazy(() => import('./components/MemorialPage').then((m) => ({ default: m.MemorialPage })));

const initialsOf = (name?: string | null) =>
  (name ?? '').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();

const localStore = new LocalStore();

/** The file a photo or document finding points to. */
function findingFileUrl(f: Finding): string | undefined {
  if (f.field === 'photo') return typeof f.value === 'string' ? f.value : undefined;
  if (f.field === 'document') return (f.value as { url?: string } | null)?.url || undefined;
  return undefined;
}

const ADD_LABEL: Record<RelativeKind, MsgKey> = { parent: 'addParent', partner: 'addPartner', child: 'addChild', sibling: 'addSibling' };

type FormState =
  | { mode: 'edit'; person: Person }
  | { mode: 'add'; kind: RelativeKind; anchorId: string; person: Person }
  | { mode: 'first'; person: Person };

/**
 * `cloud` is set in cloud mode (signed in with Google, data in Supabase).
 * Without it the app runs as the old browser-only prototype.
 */
const NO_DATA: FamilyData = { people: {}, unions: {} };

export default function App({ cloud }: { cloud?: CloudSession }) {
  const [myTrees, setMyTrees] = useState<TreeMembership[]>([]);
  const [activeTreeId, setActiveTreeId] = useState<string>(() => cloudStore.getActiveTreeId());
  const activeMembership = useMemo(
    () => myTrees.find((tr) => tr.tree_id === activeTreeId),
    [myTrees, activeTreeId],
  );
  const role: Role | undefined = cloud
    ? (activeMembership ? treeRoleToAppRole(activeMembership.role) : cloud.profile.role)
    : undefined;
  const linkedPersonId = activeMembership ? activeMembership.person_id : (cloud?.profile.person_id ?? null);
  const [devAdmin, setDevAdmin] = useState(prefs.get('admin') !== 'false');
  const isOwner = cloud ? role === 'admin' : devAdmin;
  const isEditor = cloud ? (role === 'admin' || role === 'member') : devAdmin;
  const isAdmin = isEditor;
  const isGuest = role === 'guest';
  const isViewer = role === 'viewer';
  const namesOnly = role === 'pending';
  const editMode: 'none' | 'suggest' | 'edit' = namesOnly || isGuest || isViewer ? 'none' : 'edit';
  const unlinkedCloud = Boolean(cloud && (isGuest || isViewer || !linkedPersonId));
  const [treeMembers, setTreeMembers] = useState<TreeMemberDetail[]>([]);
  const [treeInvites, setTreeInvites] = useState<TreeInvite[]>([]);
  const [nextStepDismissed, setNextStepDismissed] = useState(false);

  // Load the signed-in user's tree memberships and redeem #join/<code> invite links if present
  useEffect(() => {
    if (!cloud || cloud.profile.role === 'guest') return;
    let cancelled = false;
    (async () => {
      const joinCode = parseJoinCodeFromHash(location.hash);
      if (joinCode) {
        try {
          const accepted = await cloudStore.acceptTreeInvite(joinCode);
          if (!cancelled) {
            history.replaceState(history.state, '', location.pathname + location.search);
            cloudStore.setActiveTreeId(accepted.tree_id);
            setActiveTreeId(accepted.tree_id);
            showToast(translate(lang, 'inviteAccepted', { tree: accepted.tree_name }));
          }
        } catch (e) {
          if (!cancelled) showToast(e instanceof Error ? e.message : String(e));
        }
      }
      const list = await cloudStore.listMyTrees();
      if (cancelled || !list.length) return;
      setMyTrees(list);
      if (!list.some((tr) => tr.tree_id === cloudStore.getActiveTreeId())) {
        cloudStore.setActiveTreeId(list[0].tree_id);
        setActiveTreeId(list[0].tree_id);
      }
    })();
    return () => { cancelled = true; };
  }, [cloud?.profile.user_id, cloud?.profile.role]); // eslint-disable-line react-hooks/exhaustive-deps

  const switchTree = (treeId: string) => {
    if (treeId === activeTreeId) return;
    cloudStore.setActiveTreeId(treeId);
    setSelectedId(undefined);
    setView('tree');
    setData(null);
    setActiveTreeId(treeId);
  };

  const [data, setData] = useState<FamilyData | null>(null);
  const [loadError, setLoadError] = useState('');
  const [lang, setLang] = useState<Lang>(() => cloud?.profile.preferred_lang ?? initialLang());
  const [themeMode, setThemeMode] = useState<ThemeMode>(initialTheme);
  useEffect(() => {
    applyTheme(themeMode);
    if (themeMode !== 'system') return;
    return subscribeSystemTheme(() => applyTheme('system'));
  }, [themeMode]);
  // translate free text into the viewer's language in the browser (on by default; this browser's choice)
  const [autoTranslate, setAutoTranslate] = useState(() => recall<{ on: boolean }>('translate').on ?? true);
  useEffect(() => remember('translate', { on: autoTranslate }), [autoTranslate]);
  const [viewerId, setViewerId] = useState<string>(cloud ? (linkedPersonId ?? '') : prefs.get('viewer') ?? '');
  const [focusId, setFocusId] = useState('');
  const [selectedId, setSelectedId] = useState<string>();
  // the tree filter: a link (#side=…&up=…) wins, then this browser's last choice, then the default
  const [start] = useState(() => {
    const link = hashParams();
    const saved = unlinkedCloud ? {} : recall<{ side: Side; up: number; down: number; keep: boolean; dim: boolean }>('tree');
    return {
      side: pick(oneOf<Side>('all', 'father', 'mother')(link.get('side')), saved.side, 'all'),
      // guests and unlinked accounts start with the whole tree from afar, nobody highlighted, until they pick someone
      up: pick(gens(ALL_GENS)(link.get('up')), saved.up, unlinkedCloud ? ALL_GENS : 3),
      down: pick(gens(ALL_GENS)(link.get('down')), saved.down, unlinkedCloud ? ALL_GENS : 2),
      overview: unlinkedCloud && !link.get('p') && !link.get('f'),
      // "wide view": picking a person keeps the tree where it is
      keep: pick(flag(link.get('keep')), saved.keep, false),
      // wide view: fade everyone not on the chain to the picked person
      dim: pick(flag(link.get('dim')), saved.dim, false),
    };
  });
  const [side, setSide] = useState<Side>(start.side);
  const [up, setUp] = useState(start.up);
  const [down, setDown] = useState(start.down);
  const [overview, setOverview] = useState(start.overview);
  const [keepView, setKeepView] = useState(start.keep);
  const [dimOthers, setDimOthers] = useState(start.dim);
  /** the address is read once the tree has loaded; only then is it kept in step */
  const [urlReady, setUrlReady] = useState(false);
  /** where the tree is centred when nobody is picked (the viewer, or for guests the family's home person) */
  const [homeId, setHomeId] = useState('');
  const [view, setView] = useState<'tree' | 'admin' | 'map' | 'connect' | 'upload'>('tree');
  const [uploadFocusPersonId, setUploadFocusPersonId] = useState<string | undefined>(undefined);
  const [treeConnections, setTreeConnections] = useState<TreeConnectionEntry[]>([]);
  const [linkedBranches, setLinkedBranches] = useState<LinkedTreeBranch[]>([]);
  const [localDemoBranch, setLocalDemoBranch] = useState<LinkedTreeBranch | null>(null);
  const mobile = useIsMobile();
  const [adminTab, setAdminTab] = useState<AdminTab>('suggestions');
  const [form, setForm] = useState<FormState | null>(null);
  const [editingUnion, setEditingUnion] = useState<{ unionId: string; fromId: string } | null>(null);
  const [gallery, setGallery] = useState<{ personId: string; index?: number; adding?: boolean } | null>(null);
  const [findings, setFindings] = useState<Finding[]>(cloud ? [] : LOCAL_FINDINGS);
  const [decisions, setDecisions] = useState<Record<string, DecisionRecord>>(() => (cloud ? {} : localSavedDecisions()));
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [invitedUsers, setInvitedUsers] = useState<PendingUser[]>([]);
  const [toast, setToast] = useState('');
  const [exporting, setExporting] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab | null>(null);
  const [activeAiCalls, setActiveAiCalls] = useState<{ count: number; calls: AiCallLogEntry[] }>(() => {
    if (cloud) return { count: 0, calls: [] };
    const liveDemo = buildLocalDemoAiCalls().filter((c) => isActiveAiCallStatus(c.status));
    return { count: liveDemo.length, calls: liveDemo };
  });
  const [showResearchRunner, setShowResearchRunner] = useState(() => {
    if (typeof sessionStorage !== 'undefined' && sessionStorage.getItem('ft_open_research') === '1') {
      sessionStorage.removeItem('ft_open_research');
      return true;
    }
    return false;
  });
  const [showOnboarding, setShowOnboarding] = useState(false);
  const [isSysAdmin, setIsSysAdmin] = useState(false);
  const [showSysAdmin, setShowSysAdmin] = useState(false);
  const [memorialRoute, setMemorialRoute] = useState(() => parseMemorialHash(location.hash));
  const [memorials, setMemorials] = useState<Record<string, TreeMemorialRecord>>(() =>
    cloud ? {} : loadLocalMemorials(),
  );

  useEffect(() => {
    const syncMemorial = () => setMemorialRoute(parseMemorialHash(location.hash));
    window.addEventListener('hashchange', syncMemorial);
    window.addEventListener('popstate', syncMemorial);
    return () => {
      window.removeEventListener('hashchange', syncMemorial);
      window.removeEventListener('popstate', syncMemorial);
    };
  }, []);

  useEffect(() => {
    if (!cloud || cloud.sampleMode) {
      setMemorials(loadLocalMemorials());
      return;
    }
    if (isGuest || namesOnly) {
      setMemorials({});
      return;
    }
    let cancelled = false;
    cloudStore
      .listTreeMemorials(activeTreeId)
      .then((list) => {
        if (!cancelled) {
          setMemorials(Object.fromEntries(list.map((m) => [m.person_id, m])));
        }
      })
      .catch(() => {
        if (!cancelled) setMemorials({});
      });
    return () => {
      cancelled = true;
    };
  }, [cloud, activeTreeId, isGuest, namesOnly]);

  useEffect(() => {
    if (!cloud || cloud.profile.role === 'guest') return;
    let cancelled = false;
    cloudStore.isSystemAdmin().then((ok) => {
      if (!cancelled) setIsSysAdmin(ok);
    });
    return () => { cancelled = true; };
  }, [cloud?.profile.user_id, cloud?.profile.role]); // eslint-disable-line react-hooks/exhaustive-deps

  // Track live in-progress AI calls for signed-in cloud users (Realtime + idle-free polling fallback)
  useEffect(() => {
    if (!cloud || cloud.sampleMode || isGuest) return;
    let cancelled = false;
    const refresh = () => {
      cloudStore
        .getMyActiveAiCalls()
        .then((res) => {
          if (!cancelled) setActiveAiCalls(res);
        })
        .catch(() => undefined);
    };
    refresh();
    const unsub = cloudStore.subscribeMyAiCalls(cloud.profile.user_id, refresh);
    return () => {
      cancelled = true;
      unsub();
    };
  }, [cloud?.profile.user_id, cloud?.sampleMode, isGuest]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!cloud || cloud.sampleMode || isGuest || activeAiCalls.count <= 0) return;
    const id = window.setInterval(() => {
      cloudStore
        .getMyActiveAiCalls()
        .then((res) => setActiveAiCalls(res))
        .catch(() => undefined);
    }, 4000);
    return () => window.clearInterval(id);
  }, [cloud, isGuest, activeAiCalls.count]);
  // every signed-in family member may export (not guests, viewers, or accounts waiting for approval)
  const canExport = !isGuest && !namesOnly && !isViewer;
  const toastTimer = useRef<number>();

  const t = useMemo(() => (key: Parameters<typeof translate>[1], vars?: Record<string, string>) => translate(lang, key, vars), [lang]);

  const showToast = (msg: string) => {
    setToast(msg);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(''), 4000);
  };

  // load the tree (again whenever the account's role changes)
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        let d: FamilyData;
        let home: string | undefined;
        if (!cloud) d = await localStore.load();
        else if (cloud.sampleMode) {
          d = SAMPLE_TREE_DATA;
          home = SAMPLE_HOME_ID;
          setFindings(SAMPLE_FINDINGS);
        } else if (isGuest || namesOnly) {
          // waiting accounts see what guests see (older databases without guest_tree: names only)
          const g = await cloudStore.loadGuest().catch((e) => (isGuest ? Promise.reject(e) : null));
          d = g ? g.data : await cloudStore.load(true);
          home = g?.home;
        } else d = await cloudStore.load(false);
        if (cancelled) return;
        setData(d);
        const own = linkedPersonId;
        const firstId = Object.keys(d.people)[0] ?? '';
        // guests and unlinked cloud accounts have no card of their own
        const viewer = cloud
          ? (own && d.people[own] ? own : '')
          : ([viewerId].find((id) => id && d.people[id]) ?? firstId);
        setViewerId(viewer);
        const treeHome = activeMembership?.home_person_id ?? home;
        const center = viewer || (treeHome && d.people[treeHome] ? treeHome : firstId);
        setHomeId(center);
        // deep links: #p=<person shown> &f=<person in the middle> &view=map|admin &tab=<admin tab>
        const params = hashParams();
        const linked = params.get('p');
        const linkedFocus = params.get('f');
        const has = (id: string | null): id is string => Boolean(id && d.people[id]);
        if (has(linked)) setSelectedId(linked);
        setFocusId(has(linkedFocus) ? linkedFocus : has(linked) ? linked : center);
        const linkedView = params.get('view');
        if (linkedView === 'map' && !namesOnly) setView('map');
        if (linkedView === 'connect' && !namesOnly && !isGuest) setView('connect');
        if (linkedView === 'upload' && !namesOnly && (!isGuest || cloud?.sampleMode)) setView('upload');
        if (isAdmin && (linkedView === 'admin' || linkedView === 'review' || linkedView === 'research-tree')) {
          const tab = oneOf<AdminTab>('suggestions', 'research', 'researchTree', 'users', 'import')(params.get('tab'));
          setView('admin');
          setAdminTab(linkedView === 'review' ? 'research' : linkedView === 'research-tree' ? 'researchTree' : tab ?? 'suggestions');
        }
        setUrlReady(true);
        if (!cloud || cloud.sampleMode) {
          const demo = buildLocalDemoConnection(d);
          setTreeConnections(demo ? [demo.connection] : []);
          setLocalDemoBranch(demo ? demo.branch : null);
          setLinkedBranches([]);
        } else if (!isGuest && !namesOnly) {
          const [conns, branchPayload] = await Promise.all([
            cloudStore.listTreeConnections(),
            cloudStore.getLinkedTreeBranches(),
          ]);
          if (cancelled) return;
          setTreeConnections(conns);
          setLinkedBranches(branchPayload.branches);
        } else {
          setTreeConnections([]);
          setLinkedBranches([]);
        }
        if (cloud && isEditor) {
          const [f, dec, sug, mems] = await Promise.all([
            cloudStore.loadFindings(),
            cloudStore.loadDecisions(),
            cloudStore.listSuggestions(),
            cloudStore.listTreeMembers(),
          ]);
          if (cancelled) return;
          setFindings(f);
          setDecisions(dec);
          setSuggestions(sug);
          setTreeMembers(mems);
          if (isOwner) {
            const [prof, inv, tInv] = await Promise.all([
              cloudStore.listProfiles(),
              cloudStore.listPendingUsers(),
              cloudStore.listTreeInvites(),
            ]);
            if (cancelled) return;
            setProfiles(prof);
            setInvitedUsers(inv);
            setTreeInvites(tInv);
          }
        }
      } catch (e) {
        if (!cancelled) setLoadError(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => { cancelled = true; };
  }, [role, activeTreeId]); // eslint-disable-line react-hooks/exhaustive-deps

  // when an admin links this very account to a person, center on them
  useEffect(() => {
    const own = linkedPersonId;
    if (own && data?.people[own]) {
      setViewerId(own);
      setFocusId(own);
    }
  }, [linkedPersonId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = isRtl(lang) ? 'rtl' : 'ltr';
    document.title = translate(lang, 'appTitle');
    prefs.set('lang', lang);
  }, [lang]);

  useEffect(() => { if (!isGuest) prefs.set('viewer', viewerId || null); }, [viewerId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!cloud) prefs.set('admin', String(devAdmin)); }, [devAdmin, cloud]);
  useEffect(() => {
    if (!cloud) try { localStorage.setItem(DECISIONS_KEY, JSON.stringify(decisions)); } catch { /* full */ }
  }, [decisions, cloud]);

  // keep the address in step with the screen, so it can be shared as a link
  useEffect(() => {
    if (!urlReady) return;
    const inAdmin = view === 'admin';
    const clear = (keys: string[]) => Object.fromEntries(keys.map((k) => [k, null]));
    setHash({
      view: view === 'tree' ? null : view,
      tab: inAdmin ? adminTab : null,
      p: selectedId ?? null,
      pt: selectedId ? undefined : null, // the person panel's own tab, written by the panel
      f: !overview && focusId && focusId !== (selectedId ?? viewerId) ? focusId : null,
      side: side === 'all' ? null : side,
      up: up === 3 ? null : showGens(up, ALL_GENS),
      down: down === 2 ? null : showGens(down, ALL_GENS),
      keep: keepView ? '1' : null,
      dim: keepView && dimOthers ? '1' : null,
      ...(inAdmin && adminTab === 'research' ? {} : clear(REVIEW_KEYS)),
      ...(inAdmin && adminTab === 'researchTree' ? {} : clear(RTREE_KEYS)),
      ...(view === 'map' ? {} : clear(MAP_KEYS)),
    });
  }, [urlReady, view, adminTab, selectedId, focusId, overview, side, up, down, viewerId, keepView, dimOthers]);
  useEffect(() => { if (!isGuest) remember('tree', { side, up, down, keep: keepView, dim: dimOthers }); }, [isGuest, side, up, down, keepView, dimOthers]);

  // Back / Forward in the browser: show what the address says
  useEffect(() => onHistoryMove(() => {
    if (!data) return;
    const params = hashParams();
    const has = (id: string | null): id is string => Boolean(id && data.people[id]);
    const p = params.get('p');
    const f = params.get('f');
    setSelectedId(has(p) ? p : undefined);
    setFocusId(has(f) ? f : has(p) ? p : viewerId || homeId);
    if (has(p) || has(f)) setOverview(false);
    const v = params.get('view');
    const tab = oneOf<AdminTab>('suggestions', 'research', 'researchTree', 'users', 'import')(params.get('tab'));
    setView(
      v === 'map' && !namesOnly
        ? 'map'
        : v === 'connect' && !namesOnly && !isGuest
          ? 'connect'
          : v === 'upload' && !namesOnly && (!isGuest || cloud?.sampleMode)
            ? 'upload'
            : v === 'admin' && isAdmin
              ? 'admin'
              : 'tree',
    );
    if (tab) setAdminTab(tab);
    // the tree filter: what is not in the address is the default
    setSide(oneOf<Side>('all', 'father', 'mother')(params.get('side')) ?? 'all');
    setUp(gens(ALL_GENS)(params.get('up')) ?? 3);
    setDown(gens(ALL_GENS)(params.get('down')) ?? 2);
  }), [data, viewerId, homeId, isAdmin, isGuest, namesOnly, cloud?.sampleMode]);

  const mergedTree = useMemo(
    () => (data ? mergeLinkedBranches(data, linkedBranches) : null),
    [data, linkedBranches],
  );
  const graph = useMemo(() => (mergedTree ? new FamilyGraph(mergedTree.data) : null), [mergedTree]);
  const connectedMeta = mergedTree?.connectedMeta ?? {};
  const bridgePersonIds = mergedTree?.bridgePersonIds ?? new Set<string>();
  const relations = useMemo(() => (graph && viewerId ? new RelationFinder(graph, viewerId) : undefined), [graph, viewerId]);
  // upcoming birthdays, memorial days and anniversaries (the bell and the "today" strip share these)
  const familyEvents = useFamilyEvents(data ?? NO_DATA, relations);

  const pendingConnectionsCount = useMemo(
    () =>
      isOwner
        ? treeConnections.filter(
            (c) => c.status === 'suggested' || (!c.my_approved && (c.status === 'source_approved' || c.status === 'target_approved')),
          ).length
        : 0,
    [treeConnections, isOwner],
  );

  const decideConnection = async (connectionId: string, decision: 'approve' | 'reject' | 'disconnect') => {
    if (!cloud || cloud.sampleMode) {
      setTreeConnections((prev) =>
        prev.map((c) => {
          if (c.id !== connectionId) return c;
          if (decision === 'approve') {
            return { ...c, status: 'linked', my_approved: true, other_approved: true, linked_at: new Date().toISOString() };
          }
          if (decision === 'reject') {
            return { ...c, status: 'rejected', my_approved: false };
          }
          return { ...c, status: 'disconnected', my_approved: false, disconnected_at: new Date().toISOString() };
        }),
      );
      if (decision === 'approve' && localDemoBranch && localDemoBranch.connection_id === connectionId) {
        setLinkedBranches([localDemoBranch]);
        showToast(t('connectLinkedToast'));
      } else if (decision === 'disconnect') {
        setLinkedBranches((prev) => prev.filter((b) => b.connection_id !== connectionId));
        showToast(t('connectDisconnectedToast'));
      } else if (decision === 'reject') {
        showToast(t('connectRejectedToast'));
      }
      return;
    }

    const res = await cloudStore.decideTreeConnection(connectionId, decision);
    const [conns, branchPayload] = await Promise.all([
      cloudStore.listTreeConnections(),
      cloudStore.getLinkedTreeBranches(),
    ]);
    setTreeConnections(conns);
    setLinkedBranches(branchPayload.branches);
    if (res.status === 'linked') showToast(t('connectLinkedToast'));
    else if (decision === 'approve') showToast(t('connectAskedToast'));
    else if (decision === 'disconnect') showToast(t('connectDisconnectedToast'));
    else showToast(t('connectRejectedToast'));
  };

  /**
   * Every change goes through here. Admins (and the local prototype) change the tree directly;
   * family members send the same change to the admins as a suggestion.
   */
  const commit = (next: FamilyData, summary: string) => {
    if (!data) return;
    if (cloud && !isAdmin) {
      const change = diffData(data, next);
      if (isEmptyChange(change)) return;
      cloudStore.suggest(change, summary)
        .then(() => showToast(t('suggestionSent')))
        .catch((e) => alert(`${t('saveFailed')}: ${e?.message ?? e}`));
      return;
    }
    setData(next);
    if (cloud) {
      cloudStore.save(next).catch((e) => {
        alert(`${t('saveFailed')}: ${e?.message ?? e}`);
        cloudStore.load(false).then(setData).catch(() => undefined);
      });
    } else {
      localStore.save(next).catch(() => alert('Saving failed (browser storage full?)'));
    }
  };

  if (loadError) return <div className="loading"><p className="error">{t('loadFailed')}<br /><small dir="ltr">{loadError}</small></p></div>;
  if (!data || !graph) return <div className="loading">…</div>;

  const pendingFindings = findings.filter((f) => !decisions[f.id]).length;
  const pendingSuggestions = suggestions.filter((s) => s.status === 'pending').length;
  const pendingUsers = profiles.filter((p) => p.role === 'pending').length;
  const adminBadge = pendingFindings + pendingSuggestions + pendingUsers;
  const selected = selectedId ? graph.get(selectedId) : undefined;
  const hasPeople = Object.keys(data.people).length > 0;
  const nameOf = (id: string) => {
    const p = graph.get(id);
    return p ? displayName(p, lang) : '?';
  };

  const openPerson = (id: string) => {
    // a new step in the browser's history, so Back returns to the previous person (or screen)
    if (urlReady) pushHash({ p: id, f: null, view: null, tab: null, pt: undefined });
    setOverview(false);
    setFocusId(id);
    setSelectedId(id);
    setView('tree');
  };
  /** a card clicked in the tree: in wide view it is only picked (the tree stays centred where it was) */
  const pickInTree = (id: string) => {
    if (!keepView) return openPerson(id);
    if (urlReady) pushHash({ p: id, f: focusId, view: null, tab: null, pt: undefined });
    setSelectedId(id);
  };

  const saveForm = (person: Person, unionId?: string, details?: UnionDetails) => {
    if (!form) return;
    let next: FamilyData;
    let summary: string;
    if (form.mode === 'add') {
      next = addRelative(data, form.anchorId, form.kind, person, unionId, details);
      summary = `${t(ADD_LABEL[form.kind])}: ${displayName(person, lang)} (${nameOf(form.anchorId)})`;
    } else {
      next = upsertPerson(data, person);
      summary = `${t('edit')}: ${displayName(person, lang)}`;
    }
    commit(next, summary);
    if (form.mode === 'first') {
      setViewerId(person.id);
      setFocusId(person.id);
    }
    setForm(null);
  };

  const remove = (p: Person) => {
    if (!confirm(t('confirmDelete', { name: displayName(p, lang) }))) return;
    commit(deletePerson(data, p.id), `${t('delete')}: ${displayName(p, lang)}`);
    setSelectedId(undefined);
    if (focusId === p.id) setFocusId(viewerId !== p.id ? viewerId : Object.keys(data.people).find((id) => id !== p.id) ?? '');
    if (viewerId === p.id) setViewerId('');
  };

  // ---------- research findings ----------

  /** Findings may point at a person another finding creates ("new:bh3"); resolve once that one is approved. */
  const resolvePersonId = (pid: string): string | undefined => {
    if (!pid.startsWith('new:')) return pid;
    const rec = decisions[pid.slice(4)];
    return rec?.d === 'approved' ? rec.createdIds?.[0] : undefined;
  };

  /**
   * Approve, reject or undo several findings at once (one is just a list of one).
   * Works on a local copy of the tree and the decisions, so each step sees the previous ones:
   * a new person approved earlier in the list can receive the findings that point at them.
   * Returns the ids of people the approvals created.
   */
  const decideMany = (list: Finding[], d: Decision | undefined): string[] => {
    const by = cloud ? cloud.profile.user_id : 'local';
    const at = new Date().toISOString();
    let next = data;
    const rec: Record<string, DecisionRecord> = { ...decisions };
    const changed: Finding[] = [];
    const created: string[] = [];
    const problems: string[] = [];
    const resolve = (pid: string) => {
      if (!pid.startsWith('new:')) return pid;
      const r = rec[pid.slice(4)];
      return r?.d === 'approved' ? r.createdIds?.[0] : undefined;
    };
    const step = (finding: Finding): 'done' | 'later' | 'skip' => {
      const prev = rec[finding.id];
      if (prev?.d === d) return 'skip';
      if (prev?.d === 'approved' && d !== 'approved') {
        const dependents = findings.some((x) => x.personId === `new:${finding.id}` && rec[x.id]?.d === 'approved');
        if (dependents) { problems.push(t('undoDependentsFirst')); return 'skip'; }
      }
      let f = finding;
      if (d === 'approved') {
        if ((finding.field === 'photo' || finding.field === 'document') && !findingFileUrl(finding)) { problems.push(t('fileDeleted')); return 'skip'; }
        const pid = resolve(finding.personId);
        if (!pid) return 'later';
        f = { ...finding, personId: pid };
      }
      let base = next;
      // undo a previous approval first
      if (prev?.d === 'approved') {
        if (prev.personBefore) base = upsertPerson(base, prev.personBefore);
        for (const id of prev.createdIds ?? []) base = deletePerson(base, id);
      }
      if (d === 'approved') {
        try {
          const before = base.people[f.personId];
          const found = applyFinding(base, f);
          const createdIds = Object.keys(found.people).filter((id) => !base.people[id]);
          // the saved source page goes into the documents of the person it is about
          const applied = withSourceCopy(found, f.type === 'newPerson' ? createdIds[0] : f.personId, f);
          rec[f.id] = { d, personBefore: f.type === 'field' ? before : undefined, createdIds, by, at };
          created.push(...createdIds);
          next = applied;
        } catch {
          problems.push(t('applyFailed'));
          return 'skip';
        }
      } else {
        delete rec[f.id];
        if (d === 'rejected') rec[f.id] = { d, by, at };
        next = base;
      }
      changed.push(finding);
      return 'done';
    };
    // approvals may depend on each other ("new:x" needs x first): repeat until nothing moves
    let todo = [...list];
    for (let pass = 0; todo.length && pass < 30; pass++) {
      const later = todo.filter((f) => step(f) === 'later');
      if (later.length === todo.length) break;
      todo = later;
    }
    for (const f of todo) problems.push(t('approveFirst', { name: f.personName ?? '?' }));
    if (changed.length) {
      if (next !== data) commit(next, `${t('review')}: ${changed.length === 1 ? changed[0].personName ?? '' : changed.length}`);
      setDecisions(rec);
      if (cloud) {
        (async () => {
          for (const f of changed) await cloudStore.saveDecision(f.id, rec[f.id] ?? null);
        })().catch((e) => alert(`${t('saveFailed')}: ${e?.message ?? e}`));
        if (d === 'rejected') for (const f of changed) dropRejectedFile(f, next, rec);
      }
    }
    if (problems.length) {
      const unique = [...new Set(problems)];
      if (list.length === 1) alert(unique[0]);
      else showToast(t('batchProblems', { n: String(problems.length), reason: unique[0] }));
    }
    return created;
  };
  const decide = (finding: Finding, d: Decision | undefined) => { decideMany([finding], d); };

  /** The stored file of a rejected finding that nothing else needs any more (the tree or another open finding). */
  const droppableFile = (finding: Finding, tree: FamilyData, rec: Record<string, DecisionRecord>) => {
    const url = findingFileUrl(finding);
    if (!url || !url.includes('/storage/v1/object/public/') || rec[finding.id]?.d !== 'rejected') return undefined;
    const inTree = Object.values(tree.people).some((p) => p.photo === url || p.documents?.some((doc) => doc.url === url));
    const inOther = findings.some((x) => x.id !== finding.id && rec[x.id]?.d !== 'rejected' && findingFileUrl(x) === url);
    return inTree || inOther ? undefined : url;
  };

  /** A rejected finding's saved source page that nothing else uses (the tree or another finding that isn't rejected). */
  const droppableCopy = (finding: Finding, tree: FamilyData, rec: Record<string, DecisionRecord>) => {
    const url = finding.sourceCopy?.url;
    if (!url || !url.includes('/storage/v1/object/public/') || rec[finding.id]?.d !== 'rejected') return undefined;
    const inTree = Object.values(tree.people).some((p) => p.documents?.some((doc) => doc.url === url));
    const inOther = findings.some((x) => x.id !== finding.id && rec[x.id]?.d !== 'rejected' && x.sourceCopy?.url === url);
    return inTree || inOther ? undefined : url;
  };

  /** A rejected scan or photo shouldn't take space: delete its file (and its saved source page). */
  const dropRejectedFile = async (finding: Finding, tree: FamilyData, rec: Record<string, DecisionRecord>, quiet = false) => {
    if (droppableCopy(finding, tree, rec)) {
      try {
        const stored = await cloudStore.dropSourceCopy(finding);
        setFindings((cur) => cur.map((x) => (x.id === stored.id ? stored : x)));
        finding = stored;
      } catch (e) {
        if (quiet) throw e;
        console.warn('source copy not deleted', e);
      }
    }
    const url = droppableFile(finding, tree, rec);
    if (!url) return;
    try {
      const stored = await cloudStore.dropFindingFile(finding, url);
      setFindings((cur) => cur.map((x) => (x.id === stored.id ? stored : x)));
    } catch (e) {
      if (quiet) throw e;
      alert(`${t('fileDeleteFailed')}\n${(e as Error)?.message ?? e}`);
    }
  };

  const simpleDecisions = Object.fromEntries(Object.entries(decisions).map(([k, v]) => [k, v.d]));

  // ---------- admin: suggestions & users ----------

  const decideSuggestion = async (s: Suggestion, status: 'approved' | 'rejected') => {
    try {
      if (status === 'approved') {
        const next = applyChange(data, s.change);
        await cloudStore.save(next);
        setData(next);
      }
      const who = await cloudStore.setSuggestionStatus(s.id, status);
      setSuggestions((list) => list.map((x) => (x.id === s.id ? { ...x, status, ...who } : x)));
    } catch (e) {
      alert(`${t('saveFailed')}: ${e instanceof Error ? e.message : e}`);
    }
  };

  const afterUserChange = async (p: Profile) => {
    setProfiles(await cloudStore.listProfiles());
    if (p.user_id === cloud?.profile.user_id) await cloud.refreshProfile();
  };

  // The full move from the prototype is offered only while the cloud tree is empty,
  // so stale browser data can never overwrite edits made on the live site.
  const cloudTreeEmpty = Object.keys(data.people).length === 0;
  const localData = cloud && isAdmin && cloudTreeEmpty ? localSavedData() ?? SEED_DATA : null;
  const localDecisions = localData ? localSavedDecisions() : {};
  const canImport = Boolean(localData && (Object.keys(localData.people).length || LOCAL_FINDINGS.length));
  // New research files on this computer (dev server only - builds contain none) that the cloud doesn't have yet.
  const cloudFindingIds = new Set(findings.map((f) => f.id));
  const newLocalFindings = cloud && isAdmin && !cloudTreeEmpty ? LOCAL_FINDINGS.filter((f) => !cloudFindingIds.has(f.id)) : [];
  const uploadNewFindings = async () => {
    await cloudStore.addFindings(newLocalFindings, findings.length);
    setFindings(await cloudStore.loadFindings());
    showToast(t('researchUploaded', { n: String(newLocalFindings.length) }));
    setAdminTab('research');
  };
  /**
   * Findings the cloud already has that the research files on this computer have improved
   * (a detailed score, a quote, a saved source page, a corrected value). Open ones are replaced in full;
   * decided ones only get the score and source details, so what was approved stays as it was.
   */
  // (worked out only while the tools tab is open)
  const improvedFindings = (() => {
    if (!cloud || !isAdmin || cloudTreeEmpty || view !== 'admin' || adminTab !== 'import') return [];
    // the database keeps an object's keys in its own order: compare with the keys sorted
    const stable = (v: unknown): string => (Array.isArray(v) ? `[${v.map(stable).join(',')}]`
      : v && typeof v === 'object' ? `{${Object.keys(v).sort().filter((k) => (v as Record<string, unknown>)[k] !== undefined)
        .map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`).join(',')}}`
        : JSON.stringify(v));
    const strip = (f: Finding) => stable({ ...f, addedBy: undefined, addedAt: undefined });
    const local = new Map(LOCAL_FINDINGS.map((f) => [f.id, f]));
    const out: Finding[] = [];
    for (const c of findings) {
      const l = local.get(c.id);
      if (!l) continue;
      const rec = decisions[c.id];
      const storedCopy = c.sourceCopy?.url && !c.sourceCopy.url.startsWith('local:') ? c.sourceCopy : undefined;
      // a rejected finding doesn't need a copy of its page
      const copy = storedCopy ?? (rec?.d === 'rejected' ? c.sourceCopy : l.sourceCopy);
      const keepFile = c.field === 'photo' || c.field === 'document'; // already stored: never upload it again
      const merged: Finding = rec
        ? { ...c, confidence: l.confidence, evidence: l.evidence, sourceTitle: l.sourceTitle, sourceUrl: l.sourceUrl, sourceQuote: l.sourceQuote,
            sourceCopy: copy, foundBy: l.foundBy, foundAt: l.foundAt }
        : { ...l, value: keepFile ? c.value : l.value, sourceCopy: copy, _pos: (c as Finding & { _pos?: number })._pos } as Finding;
      for (const k of Object.keys(merged) as (keyof Finding)[]) if (merged[k] === undefined) delete merged[k];
      if (strip(merged) !== strip(c)) out.push(merged);
    }
    return out;
  })();
  const updateImprovedFindings = async () => {
    await cloudStore.updateFindings(improvedFindings);
    setFindings(await cloudStore.loadFindings());
    showToast(t('findingsUpdated', { n: String(improvedFindings.length) }));
  };
  /** findings approved before source copies existed: their saved page, for the person it is about */
  const copyTargets = (() => {
    if (!cloud || !isAdmin) return [];
    const out: { f: Finding; personId: string }[] = [];
    let probe = data;
    for (const f of findings) {
      const rec = decisions[f.id];
      if (rec?.d !== 'approved' || !f.sourceCopy?.url || f.sourceCopy.url.startsWith('local:')) continue;
      const personId = f.type === 'newPerson' ? rec.createdIds?.[0] : resolvePersonId(f.personId);
      const next = withSourceCopy(probe, personId, f);
      if (next !== probe && personId) {
        out.push({ f, personId });
        probe = next;
      }
    }
    return out;
  })();
  const attachSourceCopies = async () => {
    let next = data;
    for (const { f, personId } of copyTargets) next = withSourceCopy(next, personId, f);
    await cloudStore.save(next);
    setData(next);
    showToast(t('copiesAttached', { n: String(copyTargets.length) }));
  };
  // files of findings rejected earlier (before files were deleted on rejection, or when deleting failed)
  const leftoverFiles = cloud && isAdmin ? findings.filter((f) => droppableFile(f, data, decisions)) : [];
  const cleanupLeftovers = async () => {
    const done = new Set<string>();
    for (const f of leftoverFiles) {
      const url = findingFileUrl(f)!;
      if (done.has(url)) {
        // the same file under another rejected finding: already gone, just clear this finding too
        const stored = await cloudStore.dropFindingFile(f, '');
        setFindings((cur) => cur.map((x) => (x.id === stored.id ? stored : x)));
      } else await dropRejectedFile(f, data, decisions, true);
      done.add(url);
    }
    showToast(t('cleanupDone', { n: String(leftoverFiles.length) }));
  };
  const downloadBackup = () => {
    const json = JSON.stringify({ exportedAt: new Date().toISOString(), data, decisions, findings }, null, 1);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    a.download = 'family-export.local.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  const profileMap = Object.fromEntries(profiles.map((p) => [p.user_id, p]));
  /** a finding changed by hand (a copy attached, checked in the source): keep it, and in the cloud save it */
  const updateFinding = async (next: Finding) => {
    if (cloud) await cloudStore.updateFindings([next]);
    setFindings((cur) => cur.map((x) => (x.id === next.id ? next : x)));
  };
  const reviewInfo: ReviewInfo = {
    records: decisions,
    onAttachCopy: isAdmin ? async (f, file) => {
      const url = cloud
        ? await cloudStore.uploadFile('sources', file, file.name)
        : await new Promise<string>((ok, fail) => {
          const r = new FileReader();
          r.onload = () => ok(String(r.result));
          r.onerror = () => fail(r.error);
          r.readAsDataURL(file);
        });
      await updateFinding({ ...f, sourceCopy: { url, name: file.name } });
      showToast(t('copyAttached'));
    } : undefined,
    onVerify: isAdmin ? (f) => {
      if (!f.evidence) return;
      const next = { ...f, evidence: { ...f.evidence, checkedBy: cloud ? cloud.profile.user_id : 'local', checkedAt: new Date().toISOString() } };
      updateFinding(next).catch((e) => alert(`${t('saveFailed')}: ${e?.message ?? e}`));
    } : undefined,
    nameOf: (uid) => {
      const p = uid ? profileMap[uid] ?? (uid === cloud?.profile.user_id ? cloud.profile : undefined) : undefined;
      return p ? p.display_name || p.email || undefined : undefined;
    },
  };

  const research = (
    <ReviewInfoContext.Provider value={reviewInfo}>
    <ReviewPage
      graph={graph}
      findings={findings}
      decisions={simpleDecisions}
      resolveId={resolvePersonId}
      relations={relations}
      onDecide={decide}
      onDecideMany={decideMany}
      onShowPerson={openPerson}
      embedded
    />
    </ReviewInfoContext.Provider>
  );

  const researchTree = (
    <ReviewInfoContext.Provider value={reviewInfo}>
    <ResearchTree
      data={data}
      graph={graph}
      findings={findings}
      decisions={simpleDecisions}
      resolveId={resolvePersonId}
      relations={relations}
      viewerId={viewerId}
      onDecideMany={decideMany}
      onShowPerson={openPerson}
    />
    </ReviewInfoContext.Provider>
  );

  // ---------- chrome: navigation, account menu, person panel ----------
  const navItems: NavItem[] = [
    { key: 'tree', label: t('tree'), icon: 'tree', active: view === 'tree', onClick: () => setView('tree') },
    { key: 'map', label: t('map'), icon: 'map', active: view === 'map', onClick: () => setView('map') },
    ...(!namesOnly && (!isGuest || cloud?.sampleMode) ? [{
      key: 'connect', label: t('connectTab'), icon: 'link', active: view === 'connect', badge: pendingConnectionsCount,
      onClick: () => setView('connect'),
    }] : []),
    ...(!namesOnly && (!isGuest || cloud?.sampleMode) ? [{
      key: 'upload', label: t('uploadTab'), icon: 'upload', active: view === 'upload',
      onClick: () => { setUploadFocusPersonId(undefined); setView('upload'); },
    }] : []),
    ...(isAdmin ? [{
      key: 'admin', label: cloud ? t('manage') : t('review'), icon: 'manage', active: view === 'admin', badge: adminBadge,
      onClick: () => setView('admin'),
    }] : []),
    ...(viewerId && graph.get(viewerId) ? [{ key: 'me', label: t('me'), icon: 'person', onClick: () => openPerson(viewerId) }] : []),
    ...(canExport ? [{ key: 'export', label: t('exportShort'), icon: 'download', active: exporting, onClick: () => setExporting(true) }] : []),
  ];
  const eventsBell = !namesOnly && <EventsBell data={data} relations={relations} ev={familyEvents} mobile={mobile} onOpen={openPerson} />;
  const activeAiPill = !namesOnly && !isGuest && (
    <ActiveAiCallsPill
      count={activeAiCalls.count}
      calls={activeAiCalls.calls}
      onOpenLog={() => setSettingsTab('aiCalls')}
    />
  );
  const accountMenu = (
    <AccountMenu
      avatarUrl={cloud?.profile.avatar_url}
      name={cloud?.profile.display_name ?? undefined}
      email={cloud?.profile.email}
      initials={initialsOf(cloud?.profile.display_name)}
      roleLabel={cloud ? t(`role_${role}` as MsgKey) : undefined}
      badge={0}
      onMyCard={viewerId && graph.get(viewerId) ? () => openPerson(viewerId) : undefined}
      treeSwitcher={
        cloud && myTrees.length > 1
          ? {
              trees: myTrees.map((tr) => ({ id: tr.tree_id, name: tr.name })),
              activeId: activeTreeId,
              onSelect: switchTree,
            }
          : undefined
      }
      onExport={canExport ? () => setExporting(true) : undefined}
      onCreateTree={cloud && !isGuest ? () => setShowOnboarding(true) : undefined}
      onAiKeys={!isGuest ? () => setSettingsTab(cloud ? 'profile' : 'aiCalls') : undefined}
      onResearchRunner={cloud && !isGuest && !namesOnly ? () => setShowResearchRunner(true) : undefined}
      onSystemAdmin={isSysAdmin ? () => setShowSysAdmin(true) : undefined}
      onLang={setLang}
      theme={{ mode: themeMode, set: setThemeMode }}
      autoTranslate={translationSupported() ? { on: autoTranslate, set: setAutoTranslate } : undefined}
      onSignOut={isGuest ? undefined : cloud?.signOut}
    />
  );
  // admins: everything waiting about the open person (research findings and family members' suggestions)
  const personReview = (() => {
    if (!selected || !isAdmin) return undefined;
    const id = selected.id;
    const mine = findings.filter((f) => resolvePersonId(f.personId) === id || decisions[f.id]?.createdIds?.includes(id));
    const sugs = personSuggestions(suggestions, id);
    return {
      count: mine.filter((f) => !decisions[f.id]).length + sugs.filter((s) => s.status === 'pending').length,
      content: (
        <ReviewInfoContext.Provider value={reviewInfo}>
        <PersonReview
          graph={graph}
          findings={mine}
          decisions={simpleDecisions}
          resolveId={resolvePersonId}
          onDecide={decide}
          suggestions={sugs}
          profiles={profileMap}
          onDecideSuggestion={decideSuggestion}
          onShowPerson={openPerson}
        />
        </ReviewInfoContext.Provider>
      ),
    };
  })();
  // wide view: the chain between the tree's middle person (you) and the person picked
  const chain = keepView && selected && focusId && selected.id !== focusId ? graph.chain(focusId, selected.id) : undefined;
  const step = (id: string) => ({
    id,
    name: displayName(graph.get(id)!, lang),
    label: id === viewerId ? t('youSelf') : relationLabel(relations?.get(id), lang),
  });
  // at the top of the chain both partners of the couple are shown together
  const chainTops = chain && chain.length > 2 ? graph.chainTops(chain) : undefined;
  const connection = chain && chain.length > 1 ? chain.map((id) => {
    const mate = chainTops?.get(id);
    return { ...step(id), partner: mate ? step(mate) : undefined };
  }) : undefined;
  const personPanel = selected && (
    <PersonPanel
      connection={connection}
      review={isConnectedPersonId(selected.id) ? undefined : personReview}
      graph={graph}
      person={selected}
      relations={relations}
      isAdmin={isConnectedPersonId(selected.id) ? false : isAdmin}
      editMode={isConnectedPersonId(selected.id) ? 'none' : editMode}
      onOpen={keepView ? pickInTree : openPerson}
      onEdit={() => setForm({ mode: 'edit', person: selected })}
      onEditUnion={(unionId) => setEditingUnion({ unionId, fromId: selected.id })}
      onAdd={(kind) => setForm({ mode: 'add', kind, anchorId: selected.id, person: blankPerson() })}
      onDelete={() => remove(selected)}
      onClose={() => setSelectedId(undefined)}
      onDocuments={(index, adding) => setGallery({ personId: selected.id, index, adding })}
      onAnalyzeDocs={
        !namesOnly && (!isGuest || cloud?.sampleMode) && !isConnectedPersonId(selected.id)
          ? () => {
              setUploadFocusPersonId(selected.id);
              setView('upload');
            }
          : undefined
      }
      memorial={
        selected.deceased && !isConnectedPersonId(selected.id) && !namesOnly
          ? {
              treeId: cloud && !cloud.sampleMode ? activeTreeId : 'local',
              record: memorials[selected.id],
              canManage: isEditor && !cloud?.sampleMode,
              onPublish: async (tribute: string) => {
                if (cloud && !cloud.sampleMode) {
                  const saved = await cloudStore.publishMemorialPage(selected.id, tribute, activeTreeId);
                  setMemorials((cur) => ({ ...cur, [selected.id]: saved }));
                } else {
                  const saved = saveLocalMemorial(selected.id, tribute);
                  setMemorials((cur) => ({ ...cur, [selected.id]: saved }));
                }
                showToast(t('memorialPublishedToast'));
              },
              onUnpublish: async () => {
                if (cloud && !cloud.sampleMode) {
                  await cloudStore.unpublishMemorialPage(selected.id, activeTreeId);
                } else {
                  removeLocalMemorial(selected.id);
                }
                setMemorials((cur) => {
                  const next = { ...cur };
                  delete next[selected.id];
                  return next;
                });
                showToast(t('memorialUnpublishedToast'));
              },
              onOpen: () => {
                const targetTree = cloud && !cloud.sampleMode ? activeTreeId : 'local';
                location.hash = buildMemorialHash(targetTree, selected.id);
                setMemorialRoute({ treeId: targetTree, personId: selected.id });
              },
            }
          : undefined
      }
    />
  );

  if (memorialRoute) {
    const memorialLangSelect = (
      <select className="lang" value={lang} onChange={(e) => setLang(e.target.value as Lang)} aria-label="Language">
        {LANGS.map((l) => <option key={l.code} value={l.code}>{l.label}</option>)}
      </select>
    );
    return (
      <LangContext.Provider value={{ lang, t }}>
        <Suspense fallback={<div className="loading">…</div>}>
          <MemorialPage
            treeId={memorialRoute.treeId}
            personId={memorialRoute.personId}
            langSelect={memorialLangSelect}
            localData={memorialRoute.treeId === 'local' ? data : undefined}
            localTribute={memorialRoute.treeId === 'local' ? memorials[memorialRoute.personId]?.tribute : undefined}
            localPublishedIds={memorialRoute.treeId === 'local' ? new Set(Object.keys(memorials)) : undefined}
            onBack={() => {
              history.pushState(null, '', location.pathname + location.search);
              setMemorialRoute(null);
            }}
            onOpenMemorial={(tId, pId) => {
              location.hash = buildMemorialHash(tId, pId);
              setMemorialRoute({ treeId: tId, personId: pId });
            }}
          />
        </Suspense>
      </LangContext.Provider>
    );
  }

  return (
    <LangContext.Provider value={{ lang, t }}>
    <TranslateProvider enabled={autoTranslate}>
      <div className="app">
        <header className="topbar">
          {!mobile && <div className="brand" onClick={() => setView('tree')}>
            <img className="logo" src={`${import.meta.env.BASE_URL}logo-256.png`} alt="" />
            <h1>{t('appTitle')}</h1>
          </div>}
          <div className="searchbar">
            <Icon name="search" className="searchbar-icon" />
            <SearchBox graph={graph} onPick={openPerson} />
            {mobile && activeAiPill}
            {mobile && eventsBell}
            {mobile && accountMenu}
          </div>
          {!mobile && <div className="top-actions">{activeAiPill}{eventsBell}{accountMenu}</div>}
        </header>

        {isGuest && (
          <div className="banner">
            <span>{cloud?.sampleMode ? t('sampleBanner') : t('guestBanner')}</span>
            <button className="btn primary small" onClick={cloud!.signOut}>
              {cloud?.sampleMode ? t('landingStartTree') : t('signIn')}
            </button>
          </div>
        )}

        {namesOnly && (
          <div className="banner">
            <span>{t('pendingBanner')}</span>
            {cloud && cloud.profile.attempts < 3 && (
              <button className="btn ghost small" onClick={cloud.openRegister}>{t('fixDetails')}</button>
            )}
          </div>
        )}

        {!namesOnly && view === 'tree' && isEditor && !nextStepDismissed && (
          <NextStepBanner
            pendingSuggestions={pendingSuggestions}
            pendingFindings={pendingFindings}
            canInvite={Boolean(cloud && isOwner)}
            memberCount={treeMembers.length}
            onOpenSuggestions={() => { setView('admin'); setAdminTab('suggestions'); }}
            onOpenResearch={() => { setView('admin'); setAdminTab('research'); }}
            onOpenInvite={() => { setView('admin'); setAdminTab('users'); }}
            onDismiss={() => setNextStepDismissed(true)}
          />
        )}

        <div className="app-body">
          {!namesOnly && !mobile && <NavBar variant="rail" items={navItems} />}
          <div className="workspace">
            <main className="main">
              {view !== 'admin' && view !== 'connect' && view !== 'upload' && hasPeople && (
                <FilterChips
                  side={side} up={up} down={down} showDepth={view === 'tree'} onSide={setSide} onUp={setUp} onDown={setDown}
                  maxUp={graph.get(focusId) ? graph.depthUp(focusId, side) : 1} maxDown={graph.get(focusId) ? graph.depthDown(focusId) : 0}
                  onMe={view === 'tree' && viewerId && graph.get(viewerId) ? () => openPerson(viewerId) : undefined}
                  extra={view === 'tree' ? (<>
                    <button className={`chip${keepView ? ' on' : ''}`} onClick={() => setKeepView(!keepView)} aria-pressed={keepView} title={t('keepViewHint')}>
                      <Icon name={keepView ? 'check' : 'fit'} size={18} />
                      <span className="chip-label">{t('keepView')}</span>
                    </button>
                    {keepView && (
                      <button className={`chip${dimOthers ? ' on' : ''}`} onClick={() => setDimOthers(!dimOthers)} aria-pressed={dimOthers} title={t('dimOthersHint')}>
                        {dimOthers && <Icon name="check" size={18} />}
                        <span className="chip-label">{t('dimOthers')}</span>
                      </button>
                    )}
                  </>) : undefined}
                />
              )}
              {!namesOnly && view === 'tree' && <TodayStrip data={data} relations={relations} ev={familyEvents} onOpen={openPerson} />}
              <div className="canvas">
                <Suspense fallback={<div className="loading">…</div>}>
                {view === 'admin' && isAdmin ? (
                  cloud ? (
                    <AdminPage
                      tab={adminTab}
                      onTab={setAdminTab}
                      tabs={{
                        suggestions: [
                          <SuggestionsList graph={graph} suggestions={suggestions} profiles={profileMap} onDecide={decideSuggestion} onShowPerson={openPerson} />,
                          pendingSuggestions,
                        ],
                        research: [research, pendingFindings],
                        researchTree: [researchTree, 0],
                        ...(isOwner ? {
                          users: [
                            <>
                              <FamilyInvites
                                treeName={activeMembership?.name || t('appTitle')}
                                graph={graph}
                                relations={relations}
                                meId={cloud.profile.user_id}
                                members={treeMembers}
                                invites={treeInvites}
                                onCreateInvite={async (r) => {
                                  const created = await cloudStore.createTreeInvite(r);
                                  setTreeInvites((cur) => [created, ...cur]);
                                  return created;
                                }}
                                onRevokeInvite={async (inviteId) => {
                                  await cloudStore.revokeTreeInvite(inviteId);
                                  setTreeInvites((cur) => cur.filter((x) => x.id !== inviteId));
                                }}
                                onChangeMemberRole={async (uid, r) => {
                                  await cloudStore.updateTreeMemberRole(uid, r);
                                  setTreeMembers(await cloudStore.listTreeMembers());
                                }}
                                onRemoveMember={async (uid) => {
                                  await cloudStore.removeTreeMember(uid);
                                  setTreeMembers(await cloudStore.listTreeMembers());
                                }}
                                onShowPerson={openPerson}
                              />
                              <UsersAdmin
                                graph={graph}
                                profiles={profiles}
                                pendingUsers={invitedUsers}
                                meId={cloud.profile.user_id}
                                onRole={async (p, r) => { await cloudStore.setRole(p.user_id, r); await afterUserChange(p); }}
                                onLink={async (p, pid) => {
                                  await cloudStore.link(p.user_id, pid);
                                  setData(await cloudStore.load(false)); // the Google photo may have been added
                                  await afterUserChange(p);
                                }}
                                onInvite={async (email, role, personId) => {
                                  const created = await cloudStore.inviteUser(email, role, personId);
                                  setInvitedUsers((cur) => [created, ...cur.filter((u) => u.email !== created.email)]);
                                }}
                                onDeletePending={async (email) => {
                                  await cloudStore.deletePendingUser(email);
                                  setInvitedUsers((cur) => cur.filter((u) => u.email !== email));
                                }}
                                onShowPerson={openPerson}
                              />
                            </>,
                            pendingUsers,
                          ],
                          import: [
                            <AdminTools
                              newFindings={newLocalFindings.length}
                              onUploadFindings={uploadNewFindings}
                              leftoverFiles={leftoverFiles.length}
                              onCleanup={cleanupLeftovers}
                              onBackup={downloadBackup}
                              updateFindings={improvedFindings.length}
                              onUpdateFindings={updateImprovedFindings}
                              attachCopies={copyTargets.length}
                              onAttachCopies={attachSourceCopies}
                              importPanel={canImport && localData ? (
                                <ImportPanel
                                  counts={{
                                    people: Object.keys(localData.people).length,
                                    unions: Object.keys(localData.unions).length,
                                    findings: LOCAL_FINDINGS.length,
                                    decisions: Object.keys(localDecisions).length,
                                  }}
                                  onImport={(progress) => cloudStore.importAll(localData, LOCAL_FINDINGS, localDecisions, progress)}
                                />
                              ) : undefined}
                            />,
                            newLocalFindings.length,
                          ],
                        } : {}),
                      }}
                    />
                  ) : (
                    <AdminPage tab={adminTab} onTab={setAdminTab} tabs={{ research: [research, pendingFindings], researchTree: [researchTree, 0] }} />
                  )
                ) : view === 'upload' && !namesOnly ? (
                  <AiFileUploadView
                    data={data}
                    isCloud={Boolean(cloud && !cloud.sampleMode)}
                    isEditor={isEditor}
                    initialFocusPersonId={uploadFocusPersonId}
                    onOpenAiKeys={cloud && !isGuest ? () => setSettingsTab('aiKeys') : undefined}
                    onOpenAiCalls={!isGuest ? () => setSettingsTab('aiCalls') : undefined}
                    onApplyDirectly={(next, summary) => {
                      commit(next, summary);
                    }}
                    onSuggestionSubmitted={async () => {
                      showToast(t('suggestionSent'));
                      if (cloud && isEditor) {
                        setSuggestions(await cloudStore.listSuggestions());
                      }
                    }}
                  />
                ) : view === 'connect' && !namesOnly ? (
                  <ConnectionsView
                    connections={treeConnections}
                    isOwner={isOwner || Boolean(cloud?.sampleMode)}
                    onDecide={decideConnection}
                    onOpenInTree={(pid) => {
                      setKeepView(true);
                      setView('tree');
                      openPerson(pid);
                    }}
                  />
                ) : view === 'map' && !namesOnly ? (
                  <MapView graph={graph} relations={relations} side={side} isAdmin={isAdmin} onOpenPerson={openPerson} />
                ) : hasPeople && graph.get(focusId) ? (
                  <>
                    <TreeView
                      graph={graph}
                      relations={relations}
                      focusId={focusId}
                      viewerId={viewerId}
                      selectedId={selectedId}
                      side={side}
                      up={up}
                      down={down}
                      onSelect={pickInTree}
                      panelOpen={Boolean(selected)}
                      overview={overview}
                      keepView={keepView}
                      chain={chain}
                      dimOthers={dimOthers}
                      connectedMeta={connectedMeta}
                      bridgePersonIds={bridgePersonIds}
                    />
                    {mobile && personPanel}
                  </>
                ) : (
                  <div className="empty-state">
                    <p>{t('emptyTree')}</p>
                    {isAdmin && (
                      <div className="empty-actions">
                        {cloud && canImport && (
                          <button className="btn primary" onClick={() => { setView('admin'); setAdminTab('import'); }}>{t('tabImport')}</button>
                        )}
                        <button className="btn" onClick={() => setForm({ mode: 'first', person: blankPerson() })}>{t('addFirstPerson')}</button>
                      </div>
                    )}
                  </div>
                )}
                </Suspense>
              </div>
            </main>
            {!mobile && view === 'tree' && personPanel}
          </div>
        </div>
        {!namesOnly && mobile && <NavBar variant="bar" items={navItems} />}

        {!cloud && (
          <footer className="devbar">
            <span className="dev-tag">DEV</span>
            <label>
              {t('viewingAs')}:{' '}
              <select value={viewerId} onChange={(e) => { setViewerId(e.target.value); openPerson(e.target.value); }}>
                {Object.values(data.people)
                  .sort((a, b) => displayName(a, lang).localeCompare(displayName(b, lang)))
                  .map((p) => <option key={p.id} value={p.id}>{displayName(p, lang)}</option>)}
              </select>
            </label>
            <label className="check">
              <input type="checkbox" checked={devAdmin} onChange={(e) => setDevAdmin(e.target.checked)} /> {t('admin')}
            </label>
            <span className="muted dev-note">{t('devNote')}</span>
            <button
              className="btn ghost small"
              title="Download all local changes (backup / for research)"
              onClick={() => {
                const json = JSON.stringify({ exportedAt: new Date().toISOString(), data, decisions }, null, 1);
                const a = document.createElement('a');
                a.href = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
                a.download = 'family-export.local.json';
                a.click();
                setTimeout(() => URL.revokeObjectURL(a.href), 1000);
              }}
            >
              Export
            </button>
            <button
              className="btn ghost small"
              onClick={async () => {
                if (!confirm('Reset all local changes to the imported data?')) return;
                setData(await localStore.reset());
                setDecisions({});
              }}
            >
              Reset
            </button>
          </footer>
        )}

        {toast && <div className="toast" role="status">{toast}</div>}

        {editingUnion && data.unions[editingUnion.unionId] && (() => {
          const u = data.unions[editingUnion.unionId];
          const other = graph.get(u.partners.find((p) => p !== editingUnion.fromId));
          const me = graph.get(editingUnion.fromId);
          const a = me ? displayName(me, lang) : '?';
          const b = other ? displayName(other, lang) : '?';
          return (
            <UnionForm
              union={u}
              title={t('relationshipWith', { name: b })}
              canDelete={isAdmin}
              onCancel={() => setEditingUnion(null)}
              onSave={(nu) => {
                commit(updateUnion(data, nu), `${t('editRelationship')}: ${a} – ${b}`);
                setEditingUnion(null);
              }}
              onDelete={() => {
                if (!confirm(t('confirmDeleteRelationship', { a, b }))) return;
                commit(deleteUnion(data, u.id), `${t('deleteRelationship')}: ${a} – ${b}`);
                setEditingUnion(null);
              }}
            />
          );
        })()}

        <Suspense fallback={null}>
        {settingsTab && (
          <SettingsModal
            key={settingsTab}
            initialTab={settingsTab}
            isCloud={Boolean(cloud && !cloud.sampleMode)}
            activeAiCallsCount={activeAiCalls.count}
            profile={
              cloud?.profile ?? {
                user_id: 'local-dev',
                email: 'local@example.test',
                display_name: 'Local Developer',
                avatar_url: null,
                role: 'admin',
                person_id: viewerId || null,
                claim: null,
                attempts: 0,
                registered_at: null,
                created_at: new Date().toISOString(),
              }
            }
            trees={myTrees}
            activeTreeId={activeTreeId}
            onProfileUpdated={cloud ? cloud.refreshProfile : async () => undefined}
            onLang={setLang}
            autoTranslate={translationSupported() ? { on: autoTranslate, set: setAutoTranslate } : undefined}
            onOpenBackup={canExport ? () => setExporting(true) : undefined}
            onActiveAiCallsChange={(count) => {
              setActiveAiCalls((cur) => (cur.count === count ? cur : { ...cur, count }));
            }}
            onOpenResearch={cloud && !isGuest && !namesOnly ? () => setShowResearchRunner(true) : undefined}
            onOpenUpload={!namesOnly && (!isGuest || cloud?.sampleMode) ? () => setView('upload') : undefined}
            onTreeDeleted={async () => {
              const list = await cloudStore.listMyTrees();
              setMyTrees(list);
              if (list[0]) {
                await switchTree(list[0].tree_id);
              }
            }}
            onAccountDeleted={cloud?.signOut}
            onClose={() => setSettingsTab(null)}
          />
        )}

        {showSysAdmin && isSysAdmin && (
          <SystemAdminModal onClose={() => setShowSysAdmin(false)} />
        )}

        {showOnboarding && cloud && (
          <div className="modal-backdrop" onClick={() => setShowOnboarding(false)}>
            <div onClick={(e) => e.stopPropagation()} style={{ width: '100%', maxWidth: 640 }}>
              <OnboardingWizard
                defaultFirstName={(cloud.profile.display_name ?? '').split(/\s+/)[0] ?? ''}
                defaultLastName={(cloud.profile.display_name ?? '').split(/\s+/).slice(1).join(' ')}
                onCreated={async ({ treeId, startResearch }) => {
                  const list = await cloudStore.listMyTrees();
                  setMyTrees(list);
                  await switchTree(treeId);
                  setShowOnboarding(false);
                  if (startResearch) setShowResearchRunner(true);
                }}
                onClose={() => setShowOnboarding(false)}
              />
            </div>
          </div>
        )}

        {showResearchRunner && cloud && (
          <ResearchRunnerModal
            data={data}
            currentPersonId={selectedId ?? focusId}
            onOpenAiKeys={() => setSettingsTab('aiKeys')}
            onOpenAiCalls={() => setSettingsTab('aiCalls')}
            onSuggestionSubmitted={async () => {
              if (isEditor) setSuggestions(await cloudStore.listSuggestions());
            }}
            onClose={() => setShowResearchRunner(false)}
          />
        )}

        {exporting && (
          <ExportDialog
            graph={graph}
            viewerId={viewerId}
            currentId={selectedId ?? focusId}
            findings={isAdmin ? findings : []}
            decisions={decisions}
            treeName={activeMembership?.name || t('appTitle')}
            onRestore={isEditor ? async (preview, onProgress) => {
              const { restoreBackupPreview } = await import('./lib/backup');
              const restored = await restoreBackupPreview(preview, {
                uploadPhoto: (id, blob) => (cloud ? cloudStore.uploadPhoto(id, blob) : localStore.uploadPhoto(id, blob)),
                uploadFile: (id, blob, name) => (cloud ? cloudStore.uploadFile(id, blob, name) : localStore.uploadFile(id, blob, name)),
                onProgress,
              });
              commit(restored, 'Restore from full backup ZIP');
            } : undefined}
            onClose={() => setExporting(false)}
          />
        )}

        {gallery && data.people[gallery.personId] && (
          <DocumentsGallery
            key={gallery.personId}
            person={data.people[gallery.personId]}
            editMode={editMode}
            startIndex={gallery.index}
            startAdding={gallery.adding}
            upload={(id, blob, name) => (cloud ? cloudStore.uploadFile(id, blob, name) : localStore.uploadFile(id, blob, name))}
            onSave={(documents, summary) => {
              // keep an empty list rather than dropping the field, so a suggested removal merges as a removal
              commit(upsertPerson(data, { ...data.people[gallery.personId], documents }), summary);
            }}
            onClose={() => setGallery(null)}
          />
        )}
        </Suspense>

        {form && (
          <PersonForm
            graph={graph}
            initial={form.person}
            adding={form.mode === 'add' ? { kind: form.kind, anchorId: form.anchorId } : undefined}
            onSave={saveForm}
            onCancel={() => setForm(null)}
            uploadPhoto={(id, blob) => (cloud ? cloudStore.uploadPhoto(id, blob) : localStore.uploadPhoto(id, blob))}
          />
        )}
      </div>
    </TranslateProvider>
    </LangContext.Provider>
  );
}
