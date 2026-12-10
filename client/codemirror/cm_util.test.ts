import {
  codeFolding,
  ensureSyntaxTree,
  foldable,
  foldEffect,
  foldedRanges,
} from "@codemirror/language";
import { ChangeSet, EditorState, Text } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import {
  indent,
  moveDown,
  moveUp,
  type OutlineOp,
} from "../../plugs/editor/outline_ops.ts";
import {
  extendedMarkdownLanguage,
  parseMarkdown,
} from "../markdown_parser/parser.ts";
import { diffAndPrepareChanges, refoldMovedText } from "./cm_util.ts";

function changesOf(oldString: string, newString: string) {
  const changes = ChangeSet.of(
    diffAndPrepareChanges(oldString, newString),
    oldString.length,
  );
  expect(changes.apply(Text.of(oldString.split("\n"))).toString()).toBe(
    newString,
  );
  const hunks: { from: number; to: number; inserted: string }[] = [];
  changes.iterChanges((from, to, _fromB, _toB, inserted) => {
    hunks.push({ from, to, inserted: inserted.toString() });
  });
  return hunks;
}

describe("diffAndPrepareChanges", () => {
  it("inserts a new line whole when it shares a prefix with the next line", () => {
    const before = "* [ ] @ada write docs\n* [ ] @bob fix build\n";
    const after =
      "* [ ] @ada write docs\n* [ ] @cy review plan\n* [ ] @bob fix build\n";
    expect(changesOf(before, after)).toEqual([
      { from: 22, to: 22, inserted: "* [ ] @cy review plan\n" },
    ]);
  });

  it("deletes a line whole when it shares a prefix with the next line", () => {
    const before =
      "* [ ] @ada write docs\n* [ ] @cy review plan\n* [ ] @bob fix build\n";
    const after = "* [ ] @ada write docs\n* [ ] @bob fix build\n";
    expect(changesOf(before, after)).toEqual([
      { from: 22, to: 44, inserted: "" },
    ]);
  });

  it("keeps a line appended at the end of the document whole", () => {
    expect(changesOf("- one\n- two", "- one\n- two\n- three")).toEqual([
      { from: 11, to: 11, inserted: "\n- three" },
    ]);
  });

  it("keeps text intact when the edit slides at the document edges", () => {
    changesOf("- a\n", "- b\n- a\n");
    changesOf("- a\n- b\n", "- a\n");
    changesOf("a\na\na", "a\na\na\na");
    changesOf("xa\nb", "b");
  });

  it("stays linear on long repetitive runs", () => {
    const run = "a".repeat(200_000);
    expect(changesOf(run, `${run}a`)).toHaveLength(1);
  });

  it("leaves intra-line edits alone", () => {
    expect(changesOf("one two three", "one 2 three")).toEqual([
      { from: 4, to: 7, inserted: "2" },
    ]);
  });
});

describe("refoldMovedText", () => {
  const extensions = [extendedMarkdownLanguage, codeFolding()];

  // The first line of each fold, in document order
  function folded(state: EditorState) {
    const lines: string[] = [];
    foldedRanges(state).between(0, state.doc.length, (from) => {
      lines.push(state.doc.lineAt(from).text);
    });
    return lines;
  }

  // A page with the lines that start with each of `foldAt` folded
  function page(doc: string, foldAt: string[], extra = extensions) {
    const state = EditorState.create({ doc, extensions: extra });
    ensureSyntaxTree(state, state.doc.length);
    return state.update({
      effects: foldAt
        .map((start) => {
          const line = state.doc.lineAt(`\n${doc}`.indexOf(`\n${start}`));
          return foldEffect.of(foldable(state, line.from, line.to)!);
        })
        .sort((a, b) => a.value.from - b.value.from),
    }).state;
  }

  // What setEditorText does
  function setText(state: EditorState, newText: string) {
    const tr = state.update({
      changes: diffAndPrepareChanges(state.sliceDoc(), newText),
    });
    return tr.state.update({ effects: refoldMovedText(state, tr.changes) })
      .state;
  }

  // Runs an outline command with the cursor on the line starting with `on`
  function outline(state: EditorState, op: OutlineOp, on: string) {
    const text = state.sliceDoc();
    const result = op(text, parseMarkdown(text), text.indexOf(on) + 2);
    if (result === null || result === "blocked") throw new Error(`${result}`);
    return setText(state, result.text);
  }

  const long = " with a line long enough to wrap in the editor".repeat(4);
  const list = `# Tasks

- [ ] alpha${long}
  - alpha child
    - alpha grandchild
- [x] beta${long}
  - beta child
    - beta grandchild
- gamma
  - gamma child
- delta

\`\`\`js
const fenced = 1;
\`\`\`
`;

  it("keeps a moved item folded", () => {
    const state = page(list, ["- [ ] alpha"]);
    expect(folded(outline(state, moveDown, "- [ ] alpha"))).toEqual([
      `- [ ] alpha${long}`,
    ]);
  });

  it("keeps the item it was moved over folded", () => {
    const state = page(list, ["- [x] beta"]);
    expect(folded(outline(state, moveDown, "- [ ] alpha"))).toEqual([
      `- [x] beta${long}`,
    ]);
    expect(folded(outline(state, moveUp, "- gamma"))).toEqual([
      `- [x] beta${long}`,
    ]);
  });

  it("keeps folds through repeated moves past folded items", () => {
    let state = page(list, ["- [ ] alpha", "- [x] beta", "- gamma", "```js"]);
    for (const op of [moveDown, moveDown, moveDown, moveUp, moveUp]) {
      state = outline(state, op, "- [ ] alpha");
    }
    expect(folded(state)).toEqual([
      `- [x] beta${long}`,
      `- [ ] alpha${long}`,
      "- gamma",
      "```js",
    ]);
  });

  it("keeps folds inside the children of both items", () => {
    const state = page(list, ["  - alpha child", "  - beta child"]);
    expect(folded(outline(state, moveDown, "- [ ] alpha"))).toEqual([
      "  - beta child",
      "  - alpha child",
    ]);
  });

  it("keeps a fold and the fold inside it", () => {
    const state = page(list, ["- [x] beta", "  - beta child"]);
    expect(folded(outline(state, moveUp, "- [x] beta"))).toEqual([
      `- [x] beta${long}`,
      "  - beta child",
    ]);
  });

  it("keeps short items that swap places folded", () => {
    const short = "- one\n  - 1\n- three\n  - 3\n- two\n";
    const state = page(short, ["- one", "- three"]);
    expect(folded(outline(state, moveDown, "- one"))).toEqual([
      "- three",
      "- one",
    ]);
  });

  it("follows the nearest copy when the text repeats", () => {
    const twice = "- item\n  - child\n- item\n  - child\n- last\n";
    const state = setText(
      page(twice, ["- item"]),
      "- last\n- item\n  - child\n- item\n  - child\n",
    );
    const starts: number[] = [];
    foldedRanges(state).between(0, state.doc.length, (from) => {
      starts.push(state.doc.lineAt(from).number);
    });
    expect(starts).toEqual([2]);
  });

  it("leaves a fold alone when its own text was edited", () => {
    const state = page(list, ["- [ ] alpha", "```js"]);
    // An indented item is new text everywhere, as is a checked-off task
    expect(folded(outline(state, indent, "- [x] beta"))).toEqual([
      `- [ ] alpha${long}`,
      "```js",
    ]);
    expect(
      folded(setText(state, list.replace("- [ ] alpha", "- [x] alpha"))),
    ).toEqual([`- [x] alpha${long}`, "```js"]);
    expect(
      folded(setText(state, list.replace("grandchild", "grandchild!"))),
    ).toEqual([`- [ ] alpha${long}`, "```js"]);
  });

  it("has nothing to do for folds the edit doesn't touch", () => {
    const state = page(list, ["- [ ] alpha", "```js"]);
    const changes = state.changes(
      diffAndPrepareChanges(list, list.replace("- delta", "- delta!")),
    );
    expect(refoldMovedText(state, changes)).toEqual([]);
    expect(refoldMovedText(state, state.changes())).toEqual([]);
  });

  it("copes with a page that ends up empty", () => {
    expect(folded(setText(page(list, ["- [ ] alpha"]), ""))).toEqual([]);
  });

  it("does nothing when a read-only editor drops the edit", () => {
    const state = page(
      list,
      ["- [x] beta"],
      // As readOnlyChangeFilter does
      [...extensions, EditorState.changeFilter.of(() => false)],
    );
    const after = outline(state, moveDown, "- [ ] alpha");
    expect(after.sliceDoc()).toEqual(list);
    expect(folded(after)).toEqual([`- [x] beta${long}`]);
  });
});
