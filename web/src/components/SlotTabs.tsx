import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { JSX } from "react";
import { hostEntryIcon } from "../host-icon";
import { PluginPage } from "./PluginPage";
import type { UiPluginInfo } from "../types";
import type { UiSlotEntry } from "../ui-slots";
import { useUiEntryMenu } from "../ui-entry-menu";

export interface SlotTab {
	id: string;
	label: string;
	icon?: string;
	iconSvg?: string;
	iconNode?: ReactNode;
	iconOnly?: boolean;
	element?: ReactNode;
	hint?: string;
	/** 对应插槽条目：右键标签即「隐藏」（设置页里同一条）。 */
	entry?: UiSlotEntry;
	pluginPage?: { plugin: UiPluginInfo; entry: UiSlotEntry };
}

interface SlotTabsProps {
	storageKey: string;
	tabs: SlotTab[];
	epoch: number;
	send: (msg: { type: "plugin_message"; pluginId: string; payload: unknown }) => void;
	extra?: ReactNode;
	className?: string;
	/** 通知调用方当前选中的标签（右栏 / 底部面板用它同步顶栏高亮）。 */
	onActiveChange?: (id: string) => void;
}

function tabStorageKey(storageKey: string): string {
	return `pi-web-ui:${storageKey}:tab`;
}

function loadActiveId(storageKey: string, tabs: SlotTab[]): string | null {
	try {
		const raw = localStorage.getItem(tabStorageKey(storageKey));
		if (!raw) return null;
		return tabs.some((x) => x.id === raw) ? raw : null;
	} catch {
		return null;
	}
}

function saveActiveId(storageKey: string, id: string): void {
	try {
		localStorage.setItem(tabStorageKey(storageKey), id);
	} catch {}
}

/** 插件页签图标：只走 hostEntryIcon（iconSvg > 词表名 > 第三方自绘字符）。 */
function SlotTabIcon({ icon, iconSvg }: { icon?: string; iconSvg?: string }) {
	const node = hostEntryIcon({ icon, iconSvg });
	if (!node) return null;
	return (
		<span className="slot-tab-icon" aria-hidden="true">
			{node}
		</span>
	);
}

function labelOf(tab: SlotTab): string {
	if (tab.label) return tab.label;
	const page = tab.pluginPage;
	return page?.entry.label || page?.plugin.name || tab.id;
}

export function SlotTabs({
	storageKey,
	tabs,
	epoch,
	send,
	extra,
	className,
	onActiveChange,
}: SlotTabsProps): JSX.Element | null {
	const baseId = useId();
	const openEntryMenu = useUiEntryMenu();
	const [activeId, setActiveId] = useState<string>(() => loadActiveId(storageKey, tabs) ?? tabs[0]?.id ?? "");
	const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
	const savedRef = useRef<string>("");
	const notifiedRef = useRef<string>("");

	const index = tabs.findIndex((x) => x.id === activeId);
	const active = index >= 0 ? tabs[index] : tabs[0];
	const activeIndex = active ? tabs.indexOf(active) : -1;

	useEffect(() => {
		if (!active) return;
		if (activeId !== active.id) setActiveId(active.id);
		const key = `${storageKey}:${active.id}`;
		if (savedRef.current !== key) {
			savedRef.current = key;
			saveActiveId(storageKey, active.id);
		}
		if (notifiedRef.current !== active.id) {
			notifiedRef.current = active.id;
			onActiveChange?.(active.id);
		}
	}, [active, activeId, storageKey, onActiveChange]);
	useEffect(() => {
		const onSelect = (e: Event) => {
			const detail = (e as CustomEvent).detail;
			if (!detail || detail.group !== storageKey || typeof detail.id !== "string") return;
			if (tabs.some((x) => x.id === detail.id)) {
				setActiveId(detail.id);
				savedRef.current = `${storageKey}:${detail.id}`;
				saveActiveId(storageKey, detail.id);
			}
		};
		window.addEventListener("pi:select-slot-tab", onSelect);
		return () => window.removeEventListener("pi:select-slot-tab", onSelect);
	}, [storageKey, tabs]);

	const selectTab = (tab: SlotTab): void => {
		setActiveId(tab.id);
		savedRef.current = `${storageKey}:${tab.id}`;
		saveActiveId(storageKey, tab.id);
	};

	const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, i: number): void => {
		const count = tabs.length;
		let next = -1;
		if (e.key === "ArrowRight") next = (i + 1) % count;
		else if (e.key === "ArrowLeft") next = (i - 1 + count) % count;
		else if (e.key === "Home") next = 0;
		else if (e.key === "End") next = count - 1;
		else return;
		const target = tabs[next];
		if (!target) return;
		e.preventDefault();
		selectTab(target);
		tabRefs.current[next]?.focus();
	};

	if (!active) return null;

	const panelId = `${baseId}-panel-${activeIndex}`;
	const cls = className ? `slot-tabs ${className}` : "slot-tabs";
	// 只有一个标签时不画标签栏：单面板的抽屉（比如右栏只剩文件、底部只剩终端）
	// 不该多出一条“只有一个选项”的导航。
	const showBar = tabs.length > 1 || extra != null;
	return (
		<div className={cls}>
			{showBar ? (
				<div className="slot-tabs-bar" role="tablist">
					{tabs.map((tab, i) => {
						const selected = i === activeIndex;
						const tabLabel = labelOf(tab);
						const tabEntry = tab.entry ?? tab.pluginPage?.entry;
						return (
							<button
								key={tab.id}
								type="button"
								role="tab"
								id={`${baseId}-tab-${i}`}
								className={`slot-tab${selected ? " active" : ""}${tab.iconOnly ? " slot-tab-icon-only" : ""}`}
								title={tab.hint ?? tabLabel}
								aria-label={tab.iconOnly ? tabLabel : undefined}
								aria-selected={selected}
								aria-controls={`${baseId}-panel-${i}`}
								tabIndex={selected ? 0 : -1}
								ref={(node) => {
									tabRefs.current[i] = node;
								}}
								onClick={() => selectTab(tab)}
								onKeyDown={(e) => onKeyDown(e, i)}
								onContextMenu={tabEntry ? (event) => openEntryMenu(event, tabEntry) : undefined}
							>
								{tab.iconNode ? (
									<span className="slot-tab-icon" aria-hidden="true">
										{tab.iconNode}
									</span>
								) : (
									<SlotTabIcon icon={tab.icon} iconSvg={tab.iconSvg} />
								)}
								{!tab.iconOnly && <span className="slot-tab-label">{tabLabel}</span>}
							</button>
						);
					})}
					{extra ? <div className="slot-tabs-extra">{extra}</div> : null}
				</div>
			) : null}
			<div className="slot-tabs-body" id={panelId} role="tabpanel" aria-labelledby={`${baseId}-tab-${activeIndex}`}>
				{active.pluginPage ? (
					<PluginPage plugin={active.pluginPage.plugin} epoch={epoch} send={send} />
				) : (
					(active.element ?? null)
				)}
			</div>
		</div>
	);
}
