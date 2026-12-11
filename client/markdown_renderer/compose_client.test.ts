// @vitest-environment happy-dom
import { BasenameIndex } from "@silverbulletmd/silverbullet/lib/resolve_path";
import { expect, test, vi } from "vitest";
import type { Client } from "../client.ts";
import { attachWidgetEventHandlers } from "../codemirror/widgets/widget_util.ts";
import { renderLuaExpression } from "../space_lua/render_widget.ts";
import {
  createRenderContext,
  disposeRendered,
  portableMarkdown,
  renderValue,
} from "./compose.ts";
import {
  expressionToPortableMarkdown,
  liveContextForClient,
  renderHostForClient,
} from "./compose_client.ts";
import { buildTestEnv, type TestEnv, testHost } from "./compose_test_env.ts";

const sandbox = vi.hoisted(() => ({
  onMessage: undefined as ((m: any) => void) | undefined,
  created: 0,
  disposed: 0,
}));
vi.mock("../sandbox/widget_sandbox_iframe.ts", () => ({
  createWidgetSandboxIFrame: (_c: any, _k: string, _s: any, cb: any) => {
    sandbox.onMessage = cb;
    sandbox.created++;
    return {
      iframe: document.createElement("iframe"),
      dispose: () => {
        sandbox.disposed++;
      },
    };
  },
}));

function sandboxClient(cachedHeight: number) {
  return {
    space: {},
    clientSystem: { spaceLuaEnv: {} },
    config: { get: (_k: string, d: unknown) => d },
    ui: { viewState: { allPages: [] } },
    widgetCache: { getCachedWidgetHeight: () => cachedHeight },
    currentName: () => "Host",
  } as any;
}

test("sandbox host reserves the cached height until the iframe attaches", async () => {
  const host = renderHostForClient(sandboxClient(320), { sandboxKey: "k" });
  const node = host.createSandbox!({ html: "<p>x</p>" } as any);
  expect(node.style.height).toBe("320px");
  await vi.waitFor(() => expect(node.querySelector("iframe")).toBeTruthy());
  expect(node.querySelector("iframe")!.style.height).toBe("320px");
  expect(node.style.height).toBe("");
});

test("sandbox host reserves 150px when nothing is cached", () => {
  const host = renderHostForClient(sandboxClient(0), { sandboxKey: "k" });
  expect(host.createSandbox!({ html: "" } as any).style.height).toBe("150px");
});

test("sandbox messages are forwarded with the iframe", async () => {
  const seen = vi.fn();
  const host = renderHostForClient(sandboxClient(0), {
    onSandboxMessage: seen,
  });
  const node = host.createSandbox!({ html: "" } as any);
  await vi.waitFor(() => expect(node.querySelector("iframe")).toBeTruthy());
  sandbox.onMessage!({ type: "blur" });
  expect(seen).toHaveBeenCalledWith(
    { type: "blur" },
    node.querySelector("iframe"),
  );
});

test("disposing a sandbox host disposes its iframe", async () => {
  const host = renderHostForClient(sandboxClient(0), {});
  const node = host.createSandbox!({ html: "" } as any);
  await vi.waitFor(() => expect(node.querySelector("iframe")).toBeTruthy());
  const before = sandbox.disposed;
  disposeRendered(node);
  expect(sandbox.disposed).toBe(before + 1);
});

test("a sandbox host disposed before its iframe attaches never claims one", async () => {
  const host = renderHostForClient(sandboxClient(0), {});
  const before = sandbox.created;
  const node = host.createSandbox!({ html: "" } as any);
  disposeRendered(node);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(sandbox.created).toBe(before);
  expect(node.querySelector("iframe")).toBeNull();
});

function fakeClient(t: TestEnv): Client {
  return {
    clientSystem: {
      spaceLuaEnv: t.sle,
      allKnownFiles: new BasenameIndex(),
      pageScopes: testHost(t).pageScopes,
    },
    space: t.space,
    ui: { viewState: { current: { path: "Workshop.md" }, allPages: [] } },
    currentPageMeta: () => ({ name: "Workshop" }),
    currentName: () => "Workshop",
    config: { get: (_k: string, d: unknown) => d },
  } as unknown as Client;
}

const copy = async (client: Client, expr: string) =>
  portableMarkdown(
    await renderLuaExpression(client, expr),
    liveContextForClient(client),
  );

test("Bake text is the fragment's text", async () => {
  const t = await buildTestEnv();
  expect(
    await expressionToPortableMarkdown(
      fakeClient(t),
      '"Status: " .. T.md("**ok**")',
    ),
  ).toEqual({ ok: true, markdown: "Status: **ok**" });
});

test("Bake button text equals Baked Sections: Update text", async () => {
  const t = await buildTestEnv();
  const client = fakeClient(t);
  const expr = 'T.md("* [ ] Alpha task")';
  const widgetCtx = createRenderContext(testHost(t), {
    hostPage: { name: "Workshop" },
    sourcePage: "Workshop",
  });
  const viaWidget = await portableMarkdown(
    await renderLuaExpression(client, expr),
    widgetCtx,
  );
  const viaUpdate = await expressionToPortableMarkdown(client, expr);
  expect(viaUpdate).toEqual(viaWidget);
  expect(viaWidget.ok && viaWidget.markdown).toContain("Alpha task");
  expect(viaWidget.ok && viaWidget.markdown).not.toContain("[[");
});

test("a widget's unlinked task gets no reference, and its checkbox stays disabled", async () => {
  const t = await buildTestEnv();
  const client = fakeClient(t);
  const expr = 'T.md("* [ ] Alpha task")';
  const expected = { ok: true, markdown: "* [ ] Alpha task" };
  expect(await copy(client, expr)).toEqual(expected);
  expect(await expressionToPortableMarkdown(client, expr)).toEqual(expected);
  const { node } = await renderValue(
    await renderLuaExpression(client, expr),
    liveContextForClient(client),
  );
  attachWidgetEventHandlers(node, client);
  const box = node.querySelector("input[type=checkbox]")!;
  expect(box.hasAttribute("disabled")).toBe(true);
  expect(node.querySelector("[data-external-task-ref]")).toBeNull();
});

test("a transcluded page's task gets a reference at its real offset", async () => {
  const t = await buildTestEnv({
    "Projects/Sketchbook": "Intro\n\n* [ ] Alpha task",
  });
  const client = fakeClient(t);
  const expr = 'T.md("![[Projects/Sketchbook]]")';
  const expected = {
    ok: true,
    markdown: "Intro\n\n* [ ] [[Projects/Sketchbook@7]] Alpha task",
  };
  expect(await copy(client, expr)).toEqual(expected);
  expect(await expressionToPortableMarkdown(client, expr)).toEqual(expected);
});

test("a task that already has a reference keeps it", async () => {
  const t = await buildTestEnv();
  const client = fakeClient(t);
  const expr = 'T.md("* [ ] [[Projects/Sketchbook@4]] Alpha task")';
  const kept = {
    ok: true,
    markdown: "* [ ] [[Projects/Sketchbook@4]] Alpha task",
  };
  expect(await copy(client, expr)).toEqual(kept);
  expect(await expressionToPortableMarkdown(client, expr)).toEqual(kept);
});

test("Bake refuses a Lua error or timeout", async () => {
  const t = await buildTestEnv();
  const client = fakeClient(t);
  expect(
    (await expressionToPortableMarkdown(client, '"**Lua timeout:** slow"')).ok,
  ).toBe(false);
  expect((await expressionToPortableMarkdown(client, "nosuch.field")).ok).toBe(
    false,
  );
});

test("the sandbox host is keyed by its content", () => {
  const host = renderHostForClient(sandboxClient(0), { sandboxKey: "k" });
  const a = host.createSandbox!({ html: "<p>x</p>", script: "s" } as any);
  const b = host.createSandbox!({ html: "<p>x</p>", script: "s" } as any);
  const c = host.createSandbox!({ html: "<p>y</p>", script: "s" } as any);
  const d = host.createSandbox!({ html: "<p>x</p>", script: "t" } as any);
  expect(a.dataset.sandboxContent).toBe(b.dataset.sandboxContent);
  expect(a.dataset.sandboxContent).not.toBe(c.dataset.sandboxContent);
  expect(a.dataset.sandboxContent).not.toBe(d.dataset.sandboxContent);
});

function linkClasses(node: HTMLElement): Record<string, string> {
  return Object.fromEntries(
    [...node.querySelectorAll("a[data-ref]")].map((a) => [
      a.getAttribute("data-ref"),
      a.className,
    ]),
  );
}

async function renderedLinkClasses(
  links: string[],
  { knownFilesLoaded = true, tracked = true } = {},
) {
  const client = fakeClient(await buildTestEnv());
  const files = client.clientSystem.allKnownFiles;
  for (const file of ["Existing.md", "A/Same.md", "B/Same.md", "plan.pdf"]) {
    files.add(file);
  }
  client.clientSystem.knownFilesLoaded = knownFilesLoaded;
  client.currentPath = () => "Workshop.md";
  client.ui.viewState.allPages = [
    { ref: "Existing", name: "Existing", aliases: ["Nickname"] },
  ] as any;
  const events: string[] = [];
  const { node } = await renderValue(
    await renderLuaExpression(client, JSON.stringify(links.join(" "))),
    liveContextForClient(
      client,
      tracked ? { track: (event) => events.push(event) } : {},
    ),
  );
  return { classes: linkClasses(node), events };
}

test("a Lua-built link to a missing page gets the editor's missing class", async () => {
  const { classes, events } = await renderedLinkClasses([
    "[[Missing Page]]",
    "[[Missing Too|alias]]",
    "[[Gone#Header]]",
    "[[Gone@3]]",
    "[[A/Gone]]",
  ]);
  expect(classes).toEqual({
    "Missing Page": "wiki-link sb-wiki-link-missing",
    "Missing Too": "wiki-link sb-wiki-link-missing",
    "Gone#Header": "wiki-link sb-wiki-link-missing",
    "Gone@3": "wiki-link sb-wiki-link-missing",
    "A/Gone": "wiki-link sb-wiki-link-missing",
  });
  // Creating a page renders the links to it again
  expect(new Set(events)).toEqual(
    new Set(
      ["Missing Page", "Missing Too", "Gone", "A/Gone"].map(
        (page) => `file:changed:${page}.md`,
      ),
    ),
  );
});

test("Lua-built links that resolve keep the plain link class", async () => {
  const links = [
    "Existing",
    "Existing|alias",
    "Existing#Header",
    "Existing@3",
    "existing",
    "Nickname",
    "A/Same",
    "plan.pdf",
    "#Header",
    "@3",
    "tag:idea",
  ];
  expect(await renderedLinkClasses(links.map((l) => `[[${l}]]`))).toEqual({
    classes: Object.fromEntries(
      links.map((l) => [l.split("|")[0], "wiki-link"]),
    ),
    events: [],
  });
});

test("Lua-built ambiguous and invalid links get the editor's classes", async () => {
  const { classes } = await renderedLinkClasses(["[[Same]]", "[[../Up]]"]);
  expect(classes).toEqual({
    Same: "wiki-link sb-wiki-link-ambiguous",
    "../Up": "wiki-link sb-wiki-link-invalid",
  });
});

test("no Lua-built link is marked before the file list is loaded", async () => {
  expect(
    await renderedLinkClasses(["[[Missing Page]]", "[[Same]]"], {
      knownFilesLoaded: false,
    }),
  ).toEqual({
    classes: { "Missing Page": "wiki-link", Same: "wiki-link" },
    // The loaded list renders them again
    events: ["file:listed", "file:listed"],
  });
});

test("a render nothing refreshes leaves its links unmarked", async () => {
  const { classes } = await renderedLinkClasses(["[[Missing Page]]"], {
    tracked: false,
  });
  expect(classes).toEqual({ "Missing Page": "wiki-link" });
});
