import { getCurrentWindow } from "@tauri-apps/api/window";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  type AppError,
  type ItemKind,
  type SectionData_Serialize as SectionData,
  type Selection,
  type SectionSummary_Serialize as SectionSummary,
  type Status_Serialize as Status,
  commands,
  events,
} from "../bindings";
import { cycleIndex } from "../lib/keyboard";
import { readStorage, writeStorage } from "../lib/storage";
import { moveTab, orderTabs, parseTabOrder } from "../lib/tabOrder";
import { useLatest } from "./useLatest";

/** Where the tab order is stored (WebView localStorage). */
const TAB_ORDER_KEY = "skysight.tabOrder";

/** When returning to the window, refetch the current tab if it was last fetched before this. */
const REFRESH_ON_FOCUS_AFTER_MS = 60_000;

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
  /** Selected tab. `null` if none selected yet (the first tab is shown). */
  const [requestedId, setRequestedId] = useState<string | null>(null);
  const [kind, setKind] = useState<ItemKind>("issues");
  const [data, setData] = useState<SectionData | null>(null);
  const [error, setError] = useState<AppError | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  /** Incrementing this refetches the current tab. */
  const [reloadToken, setReloadToken] = useState(0);

  // If the selected tab disappears (e.g. org membership changed), show the first tab. IDs are owner logins.
  const activeSection =
    sections?.find((section) => section.id === requestedId) ?? sections?.[0] ?? null;
  const activeId = activeSection?.id ?? null;
  // Don't fetch tabs with no repositories selected yet.
  const configured = activeSection?.selection != null;
  // Right after switching, don't show the previous tab's results.
  const current = data && data.sectionId === activeId && data.kind === kind ? data : null;
  const latest = useLatest({ activeId, configured, kind, current, refreshing });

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
    if (activeId === null || !configured) return;
    let active = true;
    void commands.getSection(activeId, kind).then((result) => {
      // If the tab was switched while waiting, discard the stale result.
      if (!active) return;
      if (result.status === "ok") setData(result.data);
      else setError(result.error);
    });
    return () => {
      active = false;
    };
  }, [activeId, configured, kind, reloadToken]);

  useEffect(() => {
    const subscriptions = [
      events.sectionUpdated.listen(({ payload }) => {
        void loadSections();
        const { activeId, kind } = latest.current;
        if (payload.sectionId === activeId && payload.kind === kind) {
          setReloadToken((t) => t + 1);
        }
      }),
      events.sectionsChanged.listen(() => {
        void loadSections();
        setReloadToken((t) => t + 1);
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
      const fetchedAt = latest.current.current?.fetchedAt ?? null;
      if (fetchedAt === null || Date.now() - fetchedAt > REFRESH_ON_FOCUS_AFTER_MS) {
        void refreshRef.current();
      }
    });
    return () => {
      void unlisten.then((f) => f());
    };
  }, [latest, refreshRef]);

  const selectSection = useCallback(
    (index: number) => {
      const section = sections?.[index];
      if (section) setRequestedId(section.id);
    },
    [sections],
  );

  /** Move `delta` tabs from the current one. Wraps around past either end. */
  const stepSection = useCallback(
    (delta: 1 | -1) => {
      if (!sections) return;
      const current = sections.findIndex((section) => section.id === activeId);
      const section = sections[cycleIndex(current, delta, sections.length)];
      if (section) setRequestedId(section.id);
    },
    [sections, activeId],
  );

  /**
   * Save the repositories to fetch and the conditions (`null` stops fetching). Returns an error on failure.
   * Saving makes the Rust side emit `sections-changed`, which triggers refetching the tab list and current results.
   */
  const saveSelection = useCallback(
    async (owner: string, selection: Selection | null): Promise<AppError | null> => {
      const result = await commands.saveSelection(owner, selection);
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

  /** Change the auto-refresh interval (minutes). Saved to the config file; the countdown restarts with the new interval. */
  const setPollInterval = useCallback(async (minutes: number) => {
    const result = await commands.setPollInterval(minutes);
    setError(result.status === "error" ? result.error : null);
  }, []);

  return {
    allSections,
    setHidden,
    setPollInterval,
    sections,
    reorderTabs,
    status,
    activeId,
    activeSection,
    saveSelection,
    kind,
    setKind,
    selectSection,
    stepSection,
    data: current,
    refreshing,
    refresh,
    error,
    setError,
  };
}
