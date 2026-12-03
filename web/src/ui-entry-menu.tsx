/// <reference lib="dom" />
import {
	createContext,
	useCallback,
	useContext,
	useMemo,
	type MouseEvent as ReactMouseEvent,
	type ReactNode,
} from "react";
import { appSend } from "./app-globals";
import { isEditableTarget } from "./editable-target";
import { openContextMenu } from "./context-menu-state";
import { useT, type Translate } from "./i18n";
import type { UiLayoutPrefs, UiSlotId } from "./types";
import { applyIconHide } from "./ui-layout-edit";
import { HIDDEN_FROM_LAYOUT_ITEM_IDS, REQUIRED_TOPBAR_ITEM_IDS, restoreUiItem, type UiSlotEntry } from "./ui-slots";

/**
 * 插槽条目右键菜单（**唯一实现**）：任何渲染出来的界面插槽条目都能右键「隐藏 / 恢复 / 换栏位」。
 *
 * 为什么要有这一层：设置页「界面布局」能隐藏的条目（`LayoutTab` 列出的那些）在**界面里**也该能
 * 就地隐藏——用户看到的是截图按钮，不该先去设置里找它的名字。于是把「隐藏 = 写 `uiLayout.hidden`」
 * 这件事收敛到一处，各渲染层只负责把条目接上菜单（见 `UiEntryMenuAnchor` 与 `useUiEntryMenu()`）。
 *
 * 三条不变量：
 * 1. 隐藏/恢复只走 `uiLayout`（`applyIconHide()` / `restoreUiItem()`），不另立客户端状态；
 * 2. 必需项（设置/历史/文件）与布局页不列出的分区不给「隐藏」——否则用户没有地方能恢复它；
 * 3. 「换栏位」只在给出 `bar` 的调用点提供（顶栏 / 底栏 / 左右悬浮栏之间互搬）。
 */

export type UiEntryBar = "top" | "bottom" | "left" | "right";

const BAR_SLOT: Readonly<Record<UiEntryBar, UiSlotId>> = {
	top: "topbar.primary",
	bottom: "bottombar",
	left: "sidebar.left",
	right: "sidebar.right",
};

const BAR_LABEL_KEY: Readonly<Record<UiEntryBar, "moveToTop" | "moveToBottom" | "moveToLeft" | "moveToRight">> = {
	top: "moveToTop",
	bottom: "moveToBottom",
	left: "moveToLeft",
	right: "moveToRight",
};

const BAR_ORDER: readonly UiEntryBar[] = ["top", "bottom", "left", "right"];

const HIDE_ITEM_ID = "host:hide-item";
const RESTORE_ITEM_ID = "host:restore-item";
const MOVE_ITEM_PREFIX = "host:move-";

/** 条目能否被隐藏：与设置页口径一致，必需项与「不参与布局」的分区一律不提供隐藏。 */
export function isHideableUiEntry(id: string): boolean {
	return !REQUIRED_TOPBAR_ITEM_IDS.has(id) && !HIDDEN_FROM_LAYOUT_ITEM_IDS.has(id);
}

/** 隐藏一条插槽条目：只写 `uiLayout`（`applyIconHide` 是布局页与右键菜单的共同实现）。 */
export function hideUiEntry(layout: UiLayoutPrefs | undefined, id: string): UiLayoutPrefs {
	return applyIconHide(layout, id);
}

/** 把条目搬到另一条栏位（顶/底/左右悬浮）；竖向栏位默认居中对齐。 */
export function moveUiEntryToBar(layout: UiLayoutPrefs | undefined, id: string, bar: UiEntryBar): UiLayoutPrefs {
	const slots = { ...layout?.slots, [id]: BAR_SLOT[bar] };
	const align = { ...layout?.align };
	if ((bar === "left" || bar === "right") && !align[id]) align[id] = "center";
	return {
		...layout,
		slots,
		...(align[id] ? { align } : {}),
	};
}

/** 该条目是否被用户改过（有覆盖才给「恢复」，否则菜单里全是无效项）。 */
export function hasUiEntryOverrides(layout: UiLayoutPrefs | undefined, entry: UiSlotEntry): boolean {
	return (
		(entry.userOverrides?.length ?? 0) > 0 ||
		Boolean(
			layout?.slots?.[entry.id] ||
			layout?.labels?.[entry.id] ||
			layout?.align?.[entry.id] ||
			layout?.order?.includes(entry.id),
		)
	);
}

function menuItem(id: string, label: string, order: number): UiSlotEntry {
	return {
		id,
		slot: "contextmenu.topbar",
		source: "host",
		label,
		kind: "action",
		order,
		align: "start",
		hidden: false,
		userOverrides: [],
		arrangedBy: [],
	};
}

export interface OpenUiEntryMenuOptions {
	event: ReactMouseEvent;
	entry: UiSlotEntry;
	t: Translate;
	layout?: UiLayoutPrefs;
	/** 条目当前所在的栏位；给出时才提供「移到顶部/底部/左侧/右侧」。 */
	bar?: UiEntryBar;
	/** 该栏位允许插件追加的菜单项（顶栏 = `contextmenu.topbar`）。 */
	uiContextEntries?: UiSlotEntry[];
}

/** 构建并打开单个插槽条目的右键菜单。 */
export function openUiEntryMenu({ event, entry, t, layout, bar, uiContextEntries }: OpenUiEntryMenuOptions): void {
	event.preventDefault();
	event.stopPropagation();

	const items: UiSlotEntry[] = [];
	if (bar) {
		BAR_ORDER.forEach((target, index) => {
			if (target === bar) return;
			items.push(menuItem(`${MOVE_ITEM_PREFIX}${target}`, t(BAR_LABEL_KEY[target]), 10 + index * 10));
		});
	}
	if (isHideableUiEntry(entry.id)) items.push(menuItem(HIDE_ITEM_ID, t("uiLayoutHide"), 50));
	if (hasUiEntryOverrides(layout, entry)) items.push(menuItem(RESTORE_ITEM_ID, t("uiLayoutRestore"), 60));
	// `contextmenu.topbar` 是「顶栏条目的扩展菜单」：只有栏位条目才并入，别把插件项塞进
	// 输入框 / 左栏分区 / 标签的菜单里。
	if (bar && uiContextEntries && uiContextEntries.length > 0) items.push(...uiContextEntries);

	openContextMenu({
		x: event.clientX,
		y: event.clientY,
		slot: "contextmenu.topbar",
		target: { id: entry.id, label: entry.label },
		entries: items,
		onHostAction: (action) => {
			if (action.id === HIDE_ITEM_ID) {
				appSend({ type: "set_settings", uiLayout: hideUiEntry(layout, entry.id) });
				return;
			}
			if (action.id === RESTORE_ITEM_ID) {
				appSend({ type: "set_settings", uiLayout: restoreUiItem(layout, entry.id) });
				return;
			}
			if (!action.id.startsWith(MOVE_ITEM_PREFIX)) return;
			const target = action.id.slice(MOVE_ITEM_PREFIX.length) as UiEntryBar;
			if (!(target in BAR_SLOT)) return;
			appSend({ type: "set_settings", uiLayout: moveUiEntryToBar(layout, entry.id, target) });
		},
	});
}

export interface UiEntryMenuEnv {
	layout?: UiLayoutPrefs;
	uiContextEntries?: UiSlotEntry[];
}

const UiEntryMenuContext = createContext<UiEntryMenuEnv>({});

/** 会话级设置（`uiLayout`）与顶栏插件菜单项只在这里注入一次，渲染层不必逐层传 layout。 */
export function UiEntryMenuProvider({
	layout,
	uiContextEntries,
	children,
}: UiEntryMenuEnv & { children: ReactNode }): ReactNode {
	const value = useMemo<UiEntryMenuEnv>(() => ({ layout, uiContextEntries }), [layout, uiContextEntries]);
	return <UiEntryMenuContext.Provider value={value}>{children}</UiEntryMenuContext.Provider>;
}

export type OpenUiEntryMenuAt = (event: ReactMouseEvent, entry: UiSlotEntry, bar?: UiEntryBar) => void;

/** 渲染层接到条目的右键回调；`bar` 只在栏位条目上给（那才允许换栏位）。 */
export function useUiEntryMenu(): OpenUiEntryMenuAt {
	const { layout, uiContextEntries } = useContext(UiEntryMenuContext);
	const t = useT();
	return useCallback<OpenUiEntryMenuAt>(
		(event, entry, bar) => openUiEntryMenu({ event, entry, t, layout, bar, uiContextEntries }),
		[layout, t, uiContextEntries],
	);
}

/**
 * 把「右键 → 隐藏」挂到一段任意节点上。
 *
 * 用于**不由本层渲染**的节点（插件/宿主给的 ReactNode）：包一层 `display: contents` 的锚点，
 * 既不生成盒子、也不改父级 flex 布局，只把 contextmenu 事件转给菜单。必需项直接原样返回。
 */
export function UiEntryMenuAnchor({
	entry,
	bar,
	children,
}: {
	entry: UiSlotEntry;
	bar?: UiEntryBar;
	children: ReactNode;
}): ReactNode {
	const openEntryMenu = useUiEntryMenu();
	if (!isHideableUiEntry(entry.id)) return children;
	return (
		<span
			className="ui-entry-anchor"
			onContextMenu={(event) => {
				// 输入框 / 下拉框里的右键留给原生菜单（用户要的是剪切粘贴，不是隐藏条目）。
				if (isEditableTarget(event.target)) return;
				openEntryMenu(event, entry, bar);
			}}
		>
			{children}
		</span>
	);
}
