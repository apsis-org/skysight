import { getCurrentWindow } from "@tauri-apps/api/window";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  type AppError,
  type Delta_Serialize as Delta,
  type EditField,
  type Item_Serialize as Item,
  type ItemKind,
  type NewIssue_Serialize as NewIssue,
  type CreatedIssue_Serialize as CreatedIssue,
  type SectionData_Serialize as SectionData,
  type Selection,
  type SectionSummary_Serialize as SectionSummary,
  type View,
  type Status_Serialize as Status,
  commands,
  events,
} from "../bindings";
import type { UndoNotice } from "../components/UndoToast";
import { findActiveTab, parseActiveKind, parseActiveTab } from "../lib/activeTab";
import {
  type Cell,
  FIELD_NOUN,
  type PendingEdit,
  applyDelta,
  applyPending,
  editFailure,
  errorAfterEdit,
  isEmptyDelta,
  refusedReason,
  remainingDelta,
} from "../lib/cellEdit";
import { type ChoicesResult, createChoiceCache } from "../lib/choiceCache";
import { cycleIndex } from "../lib/keyboard";
import { readStorage, writeStorage } from "../lib/storage";
import { moveTab, orderTabs, parseTabOrder } from "../lib/tabOrder";
import {
  activeView as findActiveView,
  applySavedView,
  isConfigured,
  parseActiveViews,
  viewKey,
} from "../lib/views";
import { useLatest } from "./useLatest";

/** Where the tab order is stored (WebView localStorage). */
const TAB_ORDER_KEY = "skysight.tabOrder";

/** Where the last selected tab is stored (WebView localStorage). */
const ACTIVE_TAB_KEY = "skysight.activeTab";

/** Where the last selected kind, shared by all tabs, is stored (WebView localStorage). */
const ACTIVE_KIND_KEY = "skysight.activeKind";

/** Where the last viewed view of each tab and kind is stored (WebView localStorage). */
const ACTIVE_VIEWS_KEY = "skysight.activeViews";

/** When returning to the window, refetch the current tab if it was last fetched before this. */
const REFRESH_ON_FOCUS_AFTER_MS = 60_000;

/** What can be chosen in the cell editor. Forgotten when the app quits. */
const choiceCache = createChoiceCache((id, field) => commands.getEditChoices(id, field));

/**
 * Communication with the Rust side. Holds the tab (account / org) list, app state, and the current tab's results,
 * and refetches on events such as `section-updated`.
 */
export function useSkysight() {
  /** Tab list returned by the Rust side (default order). */
  const [rawSections, setSections] = useState<SectionSummary[] | null>(null);
  /** Tab order set by dragging (logins). Empty means the default order. */
  const [tabOrder, setTabOrder] = useState<readonly string[]>(() =>
    parseTabOrder(readStorage(TAB_ORDER_KEY)),
  );
  /** Reordered tab list (including hidden tabs; shown in the show/hide menu). */
  const allSections = useMemo(
    () => (rawSections ? orderTabs(rawSections, tabOrder) : null),
    [rawSections, tabOrder],
  );
  /** Visible tabs. The `1`–`9` keys follow this order too. */
  const sections = useMemo(
    () => allSections?.filter((section) => !section.hidden) ?? null,
    [allSections],
  );
  const [status, setStatus] = useState<Status | null>(null);
  /** Last selected tab, even if it isn't in the list now. `null` if none selected yet (the first tab is shown). */
  const [requestedId, setRequestedId] = useState(() => parseActiveTab(readStorage(ACTIVE_TAB_KEY)));
  const [kind, setKind] = useState(() => parseActiveKind(readStorage(ACTIVE_KIND_KEY)));
  const [activeViews, setActiveViews] = useState(() =>
    parseActiveViews(readStorage(ACTIVE_VIEWS_KEY)),
  );
  const [data, setData] = useState<SectionData | null>(null);
  const [error, setError] = useState<AppError | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  /** Shown after a change until it disappears by itself, even when switching tabs or views. */
  const [undoNotice, setUndoNotice] = useState<UndoNotice | null>(null);
  /** Changes that failed. A failure can arrive before the change's ID does. */
  const failedChanges = useRef(new Set<number>());
  /** The cell whose change failed last. */
  const failedCell = useRef<Cell | null>(null);
  /** Changes shown in the list but not registered on the Rust side yet, oldest first. */
  const [pending, setPending] = useState<readonly PendingEdit[]>([]);
  const lastPendingId = useRef(0);
  /** Settles once every change closed so far is registered (or given up). */
  const registering = useRef<Promise<void>>(Promise.resolve());
  /** Incrementing this refetches the current tab. */
  const [reloadToken, setReloadToken] = useState(0);

  // While the selected tab isn't in the list, the first tab is shown, but the selection is kept so it comes back with the tab.
  const activeSection = sections ? findActiveTab(sections, requestedId) : null;
  const activeId = activeSection?.id ?? null;
  // Don't fetch tabs with no views yet.
  const configured = activeSection !== null && isConfigured(activeSection);
  const activeView = activeSection ? findActiveView(activeSection, kind, activeViews) : null;
  const viewName = activeView?.view.name ?? null;
  // Right after switching, don't show the previous tab's or view's results.
  // Only the owner's case may change after launch (to GitHub's spelling), which is still the same tab.
  const current =
    data &&
    data.sectionId.toLowerCase() === activeId?.toLowerCase() &&
    data.kind === kind &&
    data.view === viewName
      ? data
      : null;
  // Laid over every result, since the Rust side doesn't know about these changes yet.
  const shown = useMemo(
    () =>
      current && pending.length > 0
        ? { ...current, items: applyPending(current.items, pending) }
        : current,
    [current, pending],
  );
  const latest = useLatest({ activeId, configured, kind, viewName, current, refreshing });

  const loadSections = useCallback(async () => {
    const result = await commands.listSections();
    if (result.status === "ok") setSections(result.data);
    else setError(result.error);
  }, []);

  const loadStatus = useCallback(async () => {
    const result = await commands.getStatus();
    if (result.status === "ok") setStatus(result.data);
    else setError(result.error);
  }, []);

  useEffect(() => {
    let active = true;
    void commands.listSections().then((result) => {
      if (!active) return;
      if (result.status === "ok") setSections(result.data);
      else setError(result.error);
    });
    void commands.getStatus().then((result) => {
      if (!active) return;
      if (result.status === "ok") setStatus(result.data);
      else setError(result.error);
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (activeId === null || viewName === null) return;
    let active = true;
    void commands.getSection(activeId, kind, viewName).then((result) => {
      // If the tab or view was switched while waiting, discard the stale result.
      if (!active) return;
      if (result.status === "ok") setData(result.data);
      // The view was just renamed or deleted in the config file. The reloaded list shows what is left.
      else if (result.error.kind === "sectionNotFound") void loadSections();
      else setError(result.error);
    });
    return () => {
      active = false;
    };
  }, [activeId, viewName, kind, reloadToken, loadSections]);

  useEffect(() => {
    const subscriptions = [
      events.sectionUpdated.listen(({ payload }) => {
        void loadSections();
        const { activeId, kind } = latest.current;
        // The payload has the owner as written in the config file, whose case may differ.
        if (payload.sectionId.toLowerCase() === activeId?.toLowerCase() && payload.kind === kind) {
          setReloadToken((t) => t + 1);
        }
      }),
      events.sectionsChanged.listen(() => {
        // Load the views first, so a renamed or deleted view isn't requested by its old name.
        void loadSections().then(() => setReloadToken((t) => t + 1));
      }),
      events.editFailed.listen(({ payload }) => {
        failedCell.current = { itemId: payload.itemId, field: payload.field };
        setError(payload.error);
        const change = payload.change ?? null;
        if (change === null) return;
        failedChanges.current.add(change);
        setUndoNotice((prev) => (prev?.change === change ? null : prev));
      }),
      events.statusChanged.listen(() => {
        void loadStatus();
      }),
    ];
    return () => {
      for (const subscription of subscriptions) void subscription.then((unlisten) => unlisten());
    };
  }, [latest, loadSections, loadStatus]);

  /** Refetch the current tab (manual refresh). */
  const refresh = useCallback(async () => {
    const { activeId, configured, refreshing } = latest.current;
    if (refreshing) return;
    if (activeId === null || !configured) {
      await loadSections();
      return;
    }
    setRefreshing(true);
    const result = await commands.refresh(activeId);
    setRefreshing(false);
    if (result.status === "error") {
      setError(result.error);
      return;
    }
    setError(null);
    // If nothing changed, `section-updated` won't arrive, so refetch to update the fetched-at time.
    setReloadToken((t) => t + 1);
    void loadSections();
  }, [latest, loadSections]);

  // When returning to the window, refetch if it hasn't been fetched for a while.
  const refreshRef = useLatest(refresh);
  useEffect(() => {
    const unlisten = getCurrentWindow().onFocusChanged(({ payload: focused }) => {
      if (!focused) return;
      const { configured, viewName, current } = latest.current;
      // The tab has views, but none of this kind: nothing on screen to bring up to date.
      if (configured && viewName === null) return;
      const fetchedAt = current?.fetchedAt ?? null;
      if (fetchedAt === null || Date.now() - fetchedAt > REFRESH_ON_FOCUS_AFTER_MS) {
        void refreshRef.current();
      }
    });
    return () => {
      void unlisten.then((f) => f());
    };
  }, [latest, refreshRef]);

  /** Show the tab `id`. Persists across launches. */
  const requestTab = useCallback((id: string) => {
    setRequestedId(id);
    writeStorage(ACTIVE_TAB_KEY, id);
  }, []);

  /** Switch between issues and PRs. Persists across launches. */
  const selectKind = useCallback((next: ItemKind) => {
    setKind(next);
    writeStorage(ACTIVE_KIND_KEY, next);
  }, []);

  const selectSection = useCallback(
    (index: number) => {
      const section = sections?.[index];
      if (section) requestTab(section.id);
    },
    [sections, requestTab],
  );

  /** Move `delta` tabs from the current one. Wraps around past either end. */
  const stepSection = useCallback(
    (delta: 1 | -1) => {
      if (!sections) return;
      const current = sections.findIndex((section) => section.id === activeId);
      const section = sections[cycleIndex(current, delta, sections.length)];
      if (section) requestTab(section.id);
    },
    [sections, activeId, requestTab],
  );

  /** Remember the view to show for a tab and kind. Persists across launches. */
  const rememberView = useCallback((owner: string, kind: ItemKind, name: string) => {
    setActiveViews((prev) => {
      const next = { ...prev, [viewKey(owner, kind)]: name };
      writeStorage(ACTIVE_VIEWS_KEY, next);
      return next;
    });
  }, []);

  /** Switch the current tab to the view `name`. */
  const selectView = useCallback(
    (name: string) => {
      if (activeId !== null) rememberView(activeId, kind, name);
    },
    [activeId, kind, rememberView],
  );

  /**
   * Set up a tab: make its first views from the repositories and conditions. Returns an error on failure.
   * Saving makes the Rust side emit `sections-changed`, which triggers refetching the tab list and current results.
   */
  const setUpOwner = useCallback(
    async (owner: string, selection: Selection): Promise<AppError | null> => {
      const result = await commands.setUpOwner(owner, selection);
      if (result.status === "error") return result.error;
      setError(null);
      return null;
    },
    [],
  );

  /** Save a view and show it. `original` is the name before the change (`null` adds a view). Returns an error on failure. */
  const saveView = useCallback(
    async (
      owner: string,
      kind: ItemKind,
      original: string | null,
      view: View,
    ): Promise<AppError | null> => {
      const result = await commands.saveView(owner, kind, original, view);
      if (result.status === "error") return result.error;
      setError(null);
      setSections((prev) => prev && applySavedView(prev, owner, kind, original, view));
      rememberView(owner, kind, view.name);
      // The conditions may have changed under the same name, so don't keep showing the previous results.
      setData(null);
      setReloadToken((t) => t + 1);
      return null;
    },
    [rememberView],
  );

  /** Delete a view. Returns an error on failure. The first remaining view is shown next. */
  const deleteView = useCallback(
    async (owner: string, kind: ItemKind, name: string): Promise<AppError | null> => {
      const result = await commands.deleteView(owner, kind, name);
      if (result.status === "error") return result.error;
      setError(null);
      return null;
    },
    [],
  );

  /** Move tab `id` before tab `beforeId` (`null` means the end). The order persists across launches. */
  const reorderTabs = useCallback(
    (id: string, beforeId: string | null) => {
      if (!allSections) return;
      // Move within the order including hidden tabs, keeping hidden tabs in place.
      const shown = allSections.map((section) => section.id);
      setTabOrder((prev) => {
        const next = moveTab(shown, prev, id, beforeId);
        writeStorage(TAB_ORDER_KEY, next);
        return next;
      });
    },
    [allSections],
  );

  /** Toggle whether a tab is shown. Saved to the config file; hidden tabs are not fetched. */
  const setHidden = useCallback(async (owner: string, hidden: boolean) => {
    const result = await commands.setHidden(owner, hidden);
    setError(result.status === "error" ? result.error : null);
  }, []);

  /**
   * Change the labels, assignees, or projects of an item in `owner`'s `kind` list. Shown right away, but registered only once
   * `reading` (the latest choices of the cell) tells what is left to change, and after the changes made before it. The Rust side
   * then emits `section-updated` as the change progresses, and `edit-failed` if it can't be saved.
   */
  const editItem = useCallback(
    (
      owner: string,
      kind: ItemKind,
      item: Item,
      field: EditField,
      delta: Delta,
      reading: Promise<ChoicesResult>,
    ) => {
      if (isEmptyDelta(delta)) return;
      const reference = `${item.repository}#${item.number}`;
      const id = ++lastPendingId.current;
      setPending((prev) => [...prev, { id, item, field, delta }]);
      const cell: Cell = { itemId: item.id, field };
      const failed = failedCell.current;
      setError((prev) => errorAfterEdit(prev, failed, cell));

      const fail = (error: AppError) => {
        failedCell.current = cell;
        setError(editFailure(error, field, reference));
      };
      const register = async () => {
        const read = await reading;
        if (read.status === "error") {
          fail(read.error);
          return;
        }
        const refused = refusedReason(delta, read.data);
        if (refused !== null) fail({ kind: "edit", message: refused });
        const remaining = remainingDelta(delta, read.data);
        if (isEmptyDelta(remaining)) return;
        const target = { sectionId: owner, kind, itemId: item.id, reference };
        const saving = commands.editItem(target, field, remaining);
        setPending((prev) => prev.map((p) => (p.id === id ? { ...p, delta: remaining } : p)));
        // A list requested before the change would show the old value again, so request a new one.
        setReloadToken((t) => t + 1);
        const result = await saving;
        if (result.status === "error") {
          setError(result.error);
          setReloadToken((t) => t + 1);
          return;
        }
        setData(
          (prev) =>
            prev && {
              ...prev,
              items: prev.items.map((i) =>
                i.id === item.id ? applyDelta(i, field, remaining) : i,
              ),
            },
        );
        const change = result.data;
        setUndoNotice(
          change === null || failedChanges.current.has(change)
            ? null
            : {
                message: `Changed ${FIELD_NOUN[field]} of ${reference}`,
                change,
                cell,
              },
        );
      };
      const registered = registering.current
        .then(register)
        .catch((e: unknown) => setError({ kind: "unexpected", message: String(e) }))
        .then(() => setPending((prev) => prev.filter((p) => p.id !== id)));
      registering.current = registered;
      // Opening the same cell again must read its choices with this change.
      choiceCache.hold(item, field, registered);
    },
    [],
  );

  /**
   * Create an issue in `reference` (`owner/name`), a repository of `owner`'s tab. The Rust side adds it to the lists it
   * belongs to and emits `section-updated`. Announced here, unless adding it to projects failed (the dialog then says so).
   */
  const createIssue = useCallback(
    async (
      owner: string,
      reference: string,
      issue: NewIssue,
    ): Promise<{ created: CreatedIssue } | { error: AppError }> => {
      const result = await commands.createIssue(owner, issue);
      if (result.status === "error") return { error: result.error };
      const created = result.data;
      if (created.projectError === null) {
        setUndoNotice({
          message: `Created ${reference}#${created.number}`,
          change: null,
          url: created.url,
        });
      }
      return { created };
    },
    [],
  );

  /** Undo a change. `cell` is what it changed. */
  const undoEdit = useCallback(async (change: number, cell?: UndoNotice["cell"]) => {
    setUndoNotice(null);
    const undoing = commands.undoEdit(change);
    if (cell) choiceCache.hold({ id: cell.itemId }, cell.field, undoing);
    const result = await undoing;
    if (result.status === "error") {
      setError(result.error);
    } else if (result.data) {
      setUndoNotice({
        message:
          "Added back to the project, but its Status and other project fields could not be restored",
        change: null,
      });
    }
  }, []);

  const dismissUndo = useCallback(() => setUndoNotice(null), []);

  /** Change the auto-refresh interval (minutes). Saved to the config file; the countdown restarts with the new interval. */
  const setPollInterval = useCallback(async (minutes: number) => {
    const result = await commands.setPollInterval(minutes);
    setError(result.status === "error" ? result.error : null);
  }, []);

  /** Count shown on a tab: that of the view last viewed there, for the kind being shown. */
  const tabCount = useCallback(
    (section: SectionSummary) => findActiveView(section, kind, activeViews)?.count ?? null,
    [kind, activeViews],
  );

  return {
    allSections,
    setHidden,
    setPollInterval,
    sections,
    reorderTabs,
    status,
    activeId,
    activeSection,
    activeView,
    selectView,
    setUpOwner,
    saveView,
    deleteView,
    tabCount,
    kind,
    setKind: selectKind,
    selectSection,
    stepSection,
    data: shown,
    refreshing,
    refresh,
    error,
    setError,
    rememberedChoices: choiceCache.remembered,
    readChoices: choiceCache.read,
    prefetchChoices: choiceCache.prefetch,
    editItem,
    createIssue,
    undoNotice,
    undoEdit,
    dismissUndo,
  };
}
