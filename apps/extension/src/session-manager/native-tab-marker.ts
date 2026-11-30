type MarkerApi = {
  tabs: Pick<typeof chrome.tabs, "get" | "group" | "ungroup">;
  tabGroups: Pick<typeof chrome.tabGroups, "update">;
};

/**
 * Cosmetic native tab markers, adapted from BrowserSkill PR #507.
 * Pagehand uses one unnamed group per marked tab: unrelated tabs and user-owned
 * groups must not be moved, and group membership never grants browser control.
 */
export class NativeTabMarker {
  private readonly ownedGroups = new Map<number, number>();
  private readonly pending = new Map<number, Promise<void>>();

  constructor(
    private readonly api: MarkerApi,
    private readonly shouldMark: (tabId: number, windowId: number) => boolean,
  ) {}

  sync(tabId: number): Promise<void> {
    return this.enqueue(tabId, () => this.reconcile(tabId));
  }

  syncOwned(): void {
    for (const tabId of this.ownedGroups.keys()) void this.sync(tabId);
  }

  remove(tabId: number): Promise<void> {
    if (!this.pending.has(tabId) && !this.ownedGroups.has(tabId)) return Promise.resolve();
    return this.enqueue(tabId, () => this.clearOwned(tabId));
  }

  private enqueue(tabId: number, run: () => Promise<void>): Promise<void> {
    const next = (this.pending.get(tabId) ?? Promise.resolve())
      .then(run)
      .catch((error) => console.debug("[pagehand] native tab marker update failed", error))
      .finally(() => {
        if (this.pending.get(tabId) === next) this.pending.delete(tabId);
      });
    this.pending.set(tabId, next);
    return next;
  }

  private async getTab(tabId: number): Promise<chrome.tabs.Tab | undefined> {
    return this.api.tabs.get(tabId).catch(() => undefined);
  }

  private async clearOwned(tabId: number): Promise<void> {
    const groupId = this.ownedGroups.get(tabId);
    if (groupId === undefined) return;
    const tab = await this.getTab(tabId);
    if (tab?.groupId === groupId) await this.api.tabs.ungroup(tabId);
    this.ownedGroups.delete(tabId);
  }

  private async reconcile(tabId: number): Promise<void> {
    const tab = await this.getTab(tabId);
    const owned = this.ownedGroups.get(tabId);
    if (owned !== undefined && tab?.groupId !== owned) this.ownedGroups.delete(tabId);
    if (!tab || tab.pinned || !this.shouldMark(tabId, tab.windowId)) {
      await this.clearOwned(tabId);
      return;
    }
    if (tab.groupId !== -1) return;

    const groupId = await this.api.tabs.group({
      tabIds: [tabId],
      createProperties: { windowId: tab.windowId },
    });
    this.ownedGroups.set(tabId, groupId);
    try {
      const current = await this.getTab(tabId);
      if (
        !current ||
        current.groupId !== groupId ||
        current.pinned ||
        current.windowId !== tab.windowId ||
        !this.shouldMark(tabId, current.windowId)
      ) {
        await this.clearOwned(tabId);
        return;
      }
      await this.api.tabGroups.update(groupId, { title: "", color: "orange", collapsed: false });
    } catch (error) {
      await this.clearOwned(tabId);
      throw error;
    }
  }
}
