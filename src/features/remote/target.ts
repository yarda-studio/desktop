import { create } from "zustand";
import type { LiveSource } from "../../lib/livePayload";
import type { View } from "../../store/app";

const TAB: Record<LiveSource, View> = { scripture: "live", song: "songs", slide: "slides" };

/** The tab the phone itself switched to, if it did. */
export const usePhoneTab = create<{ tab: View | null }>(() => ({ tab: null }));

/**
 * The tab the phone's Next / Back steps and shows: what is live, so an operator
 * looking at another tab does not change what the phone controls. If the phone
 * chose the open tab itself, it means that one.
 */
export function phoneTarget(source: LiveSource, view: View, phoneTab: View | null): View {
  return phoneTab === view ? view : TAB[source];
}
