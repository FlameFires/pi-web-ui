import {
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
	type Dispatch,
	type MutableRefObject,
	type RefObject,
	type SetStateAction,
} from "react";
import { flushSync } from "react-dom";
import type { UiMessage } from "../../../types";
import { asText } from "../../../components/Message";
import { parseSkillBlock } from "../../../skill-block";

interface UseQuestionNavParams {
	messages: readonly UiMessage[];
	visibleCount: number;
	setVisibleCount: Dispatch<SetStateAction<number>>;
	isPagingActive: boolean;
	scrollRef: RefObject<HTMLDivElement | null>;
	stickRef: MutableRefObject<boolean>;
	escapedRef: MutableRefObject<boolean>;
	elsRef: MutableRefObject<Map<string, HTMLDivElement>>;
	expand: (id: string) => void;
	setPinned: Dispatch<SetStateAction<Set<string>>>;
}

/**
 * 维护提问导航条的问题索引、滚动高亮联动与目标消息跳转逻辑。
 */
export function useQuestionNav({
	messages,
	visibleCount,
	setVisibleCount,
	isPagingActive,
	scrollRef,
	stickRef,
	escapedRef,
	elsRef,
	expand,
	setPinned,
}: UseQuestionNavParams) {
	const questions = useMemo(() => {
		const qs: { id: string; text: string }[] = [];
		for (const m of messages) {
			if (m.role !== "user") continue;
			const joined = m.content
				.map((b) => asText(b)?.text ?? "")
				.filter(Boolean)
				.join(" ");
			const sb = parseSkillBlock(joined);
			const text = sb ? (sb.userMessage ?? `skill:${sb.name}`) : joined.trim();
			if (!text) continue;
			qs.push({ id: m.id, text });
		}
		return qs;
	}, [messages]);

	const qnIndex = useMemo(() => {
		const m = new Map<string, number>();
		questions.forEach((q, i) => m.set(q.id, i));
		return m;
	}, [questions]);

	const [activeIdx, setActiveIdx] = useState(-1);
	const activeIdxRef = useRef(-1);
	const activeRafRef = useRef(0);
	const questionsRef = useRef(questions);
	useEffect(() => {
		questionsRef.current = questions;
	}, [questions]);

	const updateActiveFromScroll = useCallback(() => {
		const el = scrollRef.current;
		const qs = questionsRef.current;
		if (!el || qs.length === 0) return;
		if (stickRef.current && !escapedRef.current) {
			const lastIdx = qs.length - 1;
			if (lastIdx !== activeIdxRef.current) {
				activeIdxRef.current = lastIdx;
				setActiveIdx(lastIdx);
			}
			return;
		}
		const containerTop = el.getBoundingClientRect().top;
		const margin = 140;
		let best = -1;
		for (let i = 0; i < qs.length; i++) {
			const node = elsRef.current.get(qs[i].id) ?? el.querySelector<HTMLElement>(`[data-msg-id="${qs[i].id}"]`);
			if (!node) continue;
			if (node.getBoundingClientRect().top <= containerTop + margin) best = i;
			else break;
		}
		if (best !== activeIdxRef.current) {
			activeIdxRef.current = best;
			setActiveIdx(best);
		}
	}, [elsRef, escapedRef, scrollRef, stickRef]);

	const scheduleActiveFromScroll = useCallback(() => {
		if (activeRafRef.current) return;
		activeRafRef.current = requestAnimationFrame(() => {
			activeRafRef.current = 0;
			updateActiveFromScroll();
		});
	}, [updateActiveFromScroll]);

	useEffect(() => () => cancelAnimationFrame(activeRafRef.current), []);

	useEffect(() => {
		updateActiveFromScroll();
	}, [questions, updateActiveFromScroll]);

	const jumpTo = useCallback(
		(id: string) => {
			if (isPagingActive) {
				const targetIdx = messages.findIndex((m) => m.id === id);
				if (targetIdx !== -1 && targetIdx < messages.length - visibleCount) {
					flushSync(() => {
						setVisibleCount(messages.length - targetIdx + 5);
					});
				}
			}
			flushSync(() => {
				expand(id);
				setPinned((prev) => (prev.has(id) ? prev : new Set(prev).add(id)));
			});
			const qIdx = questionsRef.current.findIndex((q) => q.id === id);
			activeIdxRef.current = qIdx;
			setActiveIdx(qIdx);
			requestAnimationFrame(() => {
				const el = scrollRef.current?.querySelector<HTMLElement>(`[data-msg-id="${id}"]`);
				if (el) {
					scrollRef.current?.querySelectorAll(".msg-flash").forEach((n) => n.classList.remove("msg-flash"));
					el.scrollIntoView({ block: "start" });
					el.classList.remove("msg-flash");
					void el.offsetWidth;
					el.classList.add("msg-flash");
					if (el !== scrollRef.current?.lastElementChild) escapedRef.current = true;
				}
			});
		},
		[expand, escapedRef, isPagingActive, messages, scrollRef, setPinned, setVisibleCount, visibleCount],
	);

	return {
		questions,
		qnIndex,
		activeIdx,
		scheduleActiveFromScroll,
		jumpTo,
	};
}
