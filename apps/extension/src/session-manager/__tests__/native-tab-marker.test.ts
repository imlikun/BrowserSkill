import { describe, expect, it, vi } from "vitest";
import { NativeTabMarker } from "../native-tab-marker";

function mock() {
  const tab = { id: 7, pinned: false, windowId: 42, groupId: -1 };
  let controlled = true;
  const get = vi.fn(async () => ({ ...tab }));
  const group = vi.fn(async (_options: chrome.tabs.GroupOptions) => {
    tab.groupId = 12;
    return 12;
  });
  const ungroup = vi.fn(async (_tabId: number) => {
    tab.groupId = -1;
  });
  const update = vi.fn(async (_id: number, _props: chrome.tabGroups.UpdateProperties) => {});
  const api = { tabs: { get, group, ungroup }, tabGroups: { update } };
  const marker = new NativeTabMarker(
    api as unknown as ConstructorParameters<typeof NativeTabMarker>[0],
    (_tabId, windowId) => controlled && windowId === 42,
  );
  return {
    tab,
    marker,
    get,
    group,
    ungroup,
    update,
    stop: () => {
      controlled = false;
    },
  };
}

describe("NativeTabMarker", () => {
  it("groups only one tab in its explicit window and is idempotent under concurrent sync", async () => {
    const f = mock();
    await Promise.all([f.marker.sync(7), f.marker.sync(7)]);
    expect(f.group).toHaveBeenCalledExactlyOnceWith({
      tabIds: [7],
      createProperties: { windowId: 42 },
    });
    expect(f.update).toHaveBeenCalledExactlyOnceWith(12, {
      title: "",
      color: "orange",
      collapsed: false,
    });
    f.stop();
    await f.marker.sync(7);
    expect(f.ungroup).toHaveBeenCalledExactlyOnceWith(7);
  });

  it.each([
    "pinned",
    "grouped",
    "uncontrolled",
    "different window",
  ])("does not group a %s tab", async (kind) => {
    const f = mock();
    if (kind === "pinned") f.tab.pinned = true;
    if (kind === "grouped") f.tab.groupId = 99;
    if (kind === "uncontrolled") f.stop();
    if (kind === "different window") f.tab.windowId = 99;
    await f.marker.sync(7);
    await f.marker.remove(7);
    expect(f.group).not.toHaveBeenCalled();
    expect(f.ungroup).not.toHaveBeenCalled();
  });

  it("never removes a later group the user moved the tab to", async () => {
    const f = mock();
    await f.marker.sync(7);
    f.tab.groupId = 99;
    await f.marker.remove(7);
    expect(f.ungroup).not.toHaveBeenCalled();
    expect(f.tab.groupId).toBe(99);
  });

  it("rolls back if control ends while tabs.group is in flight", async () => {
    const f = mock();
    f.group.mockImplementationOnce(async () => {
      f.tab.groupId = 12;
      f.stop();
      return 12;
    });
    await f.marker.sync(7);
    expect(f.update).not.toHaveBeenCalled();
    expect(f.ungroup).toHaveBeenCalledExactlyOnceWith(7);
  });

  it("rolls back if the native coloring API fails", async () => {
    const f = mock();
    f.update.mockRejectedValueOnce(new Error("tab groups unavailable"));
    await expect(f.marker.sync(7)).resolves.toBeUndefined();
    expect(f.ungroup).toHaveBeenCalledExactlyOnceWith(7);
  });
});
