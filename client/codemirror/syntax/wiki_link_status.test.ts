import { BasenameIndex } from "@silverbulletmd/silverbullet/lib/resolve_path";
import { expect, test } from "vitest";
import { buildWikiLinkClass } from "./wiki_link_status.ts";

function clientWith(pages: string[], knownFilesLoaded = true) {
  const files = new BasenameIndex();
  for (const page of pages) {
    files.add(`${page}.md`);
  }
  return {
    currentPath: () => "Notes.md",
    clientSystem: { allKnownFiles: files, knownFilesLoaded },
    fullSyncCompleted: knownFilesLoaded,
    ui: {
      viewState: {
        allPages: pages.map((name) => ({ ref: name, name })),
      },
    },
  } as any;
}

test("rendered wiki links get the editor's missing/ambiguous classes", () => {
  const wikiLinkClass = buildWikiLinkClass(
    clientWith(["Existing", "A/Same", "B/Same"]),
  );
  expect(wikiLinkClass("Missing Page")).toBe("sb-wiki-link-missing");
  expect(wikiLinkClass("Existing")).toBe("");
  expect(wikiLinkClass("Existing@3")).toBe("");
  expect(wikiLinkClass("Same")).toBe("sb-wiki-link-ambiguous");
  // Self and builtin links always resolve
  expect(wikiLinkClass("@3")).toBe("");
});

test("rendered wiki links aren't marked missing before files are known", () => {
  expect(buildWikiLinkClass(clientWith([], false))("Missing Page")).toBe("");
});
