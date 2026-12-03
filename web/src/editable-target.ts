/// <reference lib="dom" />

/**
 * 事件目标是否可编辑（输入框 / 文本域 / 下拉框 / contenteditable）。
 *
 * 右键类交互（「隐藏此条目」「会话菜单」等）用它让路：用户在输入框里右键要的是
 * 原生剪切/粘贴菜单，不是我们自己的菜单。单源住在这里，侧栏与插槽条目共用一份。
 */
export function isEditableTarget(target: EventTarget | null): boolean {
	const node = target instanceof HTMLElement ? target : null;
	if (!node) return false;
	const tag = node.tagName;
	if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
	return node.isContentEditable;
}
