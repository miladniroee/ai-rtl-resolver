import {
  applyDetectedDirection,
  forceLtrDirection,
  getElementText,
  observeBodyMutations,
  setElementDirection,
} from "../lib/dom";
import { detectParagraphDirection } from "../lib/direction";
import { initKatexDirectionFix } from "../lib/katex";

// The classic chat UI tags every message with `data-message-author-role`. The
// newer response renderer (codex-web) wraps assistant replies in
// `[data-chatgpt-assistant-response]` and marks the markdown root itself with
// `data-markdown-text-style="assistant-message"`; support all of them while the
// rollout is in progress.
const ASSISTANT =
  ':is(div[data-message-author-role="assistant"], [data-chatgpt-assistant-response], [data-markdown-text-style="assistant-message"])';

// Both user-message shapes render their text in an inner `dir="auto"` element.
// The site resolves that attribute from the first strong character of the whole
// bubble, so it is re-detected per message below. The classic UI renders plain
// text into a `whitespace-pre-wrap` div with no `dir` of its own.
const USER_TEXT_SELECTOR = [
  ':is(div[data-message-author-role="user"], [data-user-message-bubble]) [dir="auto"]',
  'div[data-message-author-role="user"] .whitespace-pre-wrap',
].join(", ");

// `#prompt-textarea` is the classic textarea; the current client uses a
// ProseMirror contenteditable inside the composer.
const COMPOSER_SELECTOR =
  '#prompt-textarea, [data-composer-input] [contenteditable="true"]';

// Paragraphs of to-do list items follow their whole (top-level) list, so the checkbox stays on the
// list's side instead of jumping to the end of an English item.
const TASK_PARAGRAPH = `:is(li:has(> input[type="checkbox"]) > p, li p:has(> input[type="checkbox"]))`;

const TASK_PARAGRAPH_SELECTOR = `${ASSISTANT} ${TASK_PARAGRAPH}`;

const BLOCK_SELECTOR = [
  `${ASSISTANT} p:not(li p)`,
  `${ASSISTANT} :is(h1, h2, h3, h4, h5, h6)`,
  `${ASSISTANT} :is(ul, ol)`,
  `${ASSISTANT} blockquote`,
  `${ASSISTANT} table`,
].join(", ");

const LIST_PARAGRAPH_SELECTOR = `${ASSISTANT} li p`;

// Math must never decide a block's direction, and its two renderings (MathML
// plus the KaTeX HTML copy) repeat the formula, which would otherwise drown out
// a short Persian sentence next to it.
const MATH_SELECTOR = ":is(.katex, math)";

// Code and formulas are LTR and isolated, so their punctuation doesn't flip in
// RTL text.
const LTR_ONLY_SELECTOR = [
  `${ASSISTANT} pre`,
  `${ASSISTANT} code`,
  `${ASSISTANT} ${MATH_SELECTOR}`,
].join(", ");

// Direction text for a response block. Math is removed (see MATH_SELECTOR) only
// when the block actually contains some, so the common case stays a plain
// native textContent read. Streaming re-runs this every frame, and cloning a
// formula-heavy block is not free, so the stripped text is memoized until the
// block's raw text changes. Weakly keyed, so entries die with unmounted blocks.
interface DirectionTextEntry {
  readonly raw: string;
  readonly stripped: string;
}

const directionTextCache = new WeakMap<Element, DirectionTextEntry>();

function getDirectionText(element: Element): string {
  if (!element.querySelector(MATH_SELECTOR)) {
    return getElementText(element);
  }

  const raw = element.textContent ?? "";
  const cached = directionTextCache.get(element);
  if (cached?.raw === raw) {
    return cached.stripped;
  }

  const clone = element.cloneNode(true);
  if (!(clone instanceof Element)) {
    return getElementText(element);
  }
  for (const math of clone.querySelectorAll(MATH_SELECTOR)) {
    math.remove();
  }
  const stripped = clone.textContent ?? "";
  directionTextCache.set(element, { raw, stripped });
  return stripped;
}

function applyTaskParagraphDirection(): void {
  for (const paragraph of document.querySelectorAll(TASK_PARAGRAPH_SELECTOR)) {
    let list = paragraph.closest("ul, ol");
    for (
      let outer = list?.parentElement?.closest("ul, ol");
      outer;
      outer = outer.parentElement?.closest("ul, ol")
    ) {
      list = outer;
    }
    if (list) {
      setElementDirection(paragraph, detectParagraphDirection(getElementText(list)));
    }
  }
}

function applyListParagraphDirection(): void {
  for (const paragraph of document.querySelectorAll(LIST_PARAGRAPH_SELECTOR)) {
    // The nearest list: nested `ul`/`ol` are detected on their own, and the
    // closest one owns the marker this paragraph sits next to.
    const listDirection = paragraph.closest("ul, ol")?.getAttribute("dir");
    if (listDirection === "rtl" || listDirection === "ltr") {
      setElementDirection(paragraph, listDirection);
    }
  }
}

function applyDirectionToChatgpt(): void {
  applyDetectedDirection(document.querySelectorAll(BLOCK_SELECTOR), getDirectionText);
  applyDetectedDirection(document.querySelectorAll(USER_TEXT_SELECTOR), getElementText);
  applyDetectedDirection(document.querySelectorAll(COMPOSER_SELECTOR), getElementText);
  // After the block pass, so `ul`/`ol` already carry their `dir`.
  applyListParagraphDirection();
  // Task items deliberately follow the outermost list, not their nearest one.
  applyTaskParagraphDirection();
  forceLtrDirection(document.querySelectorAll(LTR_ONLY_SELECTOR));
}

// Keep the composer's direction in sync while typing. A textarea's value is not
// a DOM mutation, and React can clobber `dir` on its own re-render.
function observeInputDirection(): void {
  document.addEventListener("input", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) {
      return;
    }
    const composer = target.closest(COMPOSER_SELECTOR);
    if (composer) {
      applyDetectedDirection([composer], getElementText);
    }
  });
}

export function initChatgpt(): void {
  applyDirectionToChatgpt();
  // Replies stream in by editing existing text nodes in place, which a
  // childList-only observer would miss.
  observeBodyMutations(applyDirectionToChatgpt, { characterData: true });
  observeInputDirection();
  initKatexDirectionFix();
}
