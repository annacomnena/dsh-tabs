window.__ModuleLoader__.load({
	id: "@local/dsh-tab-orchestrator",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react = require("react");

		const NAMESPACE = "tab-orchestrator";
		const MODEL_NS = "llm-pi-ai";
		const ROLES = ["searcher", "planner", "plan-reviewer", "implementer", "code-reviewer", "consultant"];
		const BOOLS = [
			{ field: "wikiEnabled", label: "启用 Wiki 文档系统（wiki_nav）", hint: "吃搜索/Wiki 模型额度，默认关" },
			{ field: "notifications", label: "启用 Windows 通知（toast）", hint: "tab 结束/汇报时弹系统通知" },
			{ field: "codegraphEnabled", label: "启用 CodeGraph 结构工具", hint: "暴露 codegraph structurally 相关工具（需 codegraph 可用）" }
		];

		// ---------------------------------------------------------------------
		// Card chrome — reimplementation of the reference `PluginCard` styling
		// (@deepseek-ai/dsh-client-ui-settings-plugins/PluginCard.module.css).
		// The reference package keeps `PluginCard` module-local (only apply/inject
		// are exported), so it cannot be imported at runtime; we reproduce its
		// visual shape with the same design tokens and behaviours so our card
		// matches the Settings → Plugins → configurable surface pixel-for-pixel.
		// ---------------------------------------------------------------------
		const CSS_ID = "@local/dsh-tab-orchestrator/TabOrchestratorCard.css";
		const CARDF_CSS = [
			".dshto_card{list-style:none;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-3);border-radius:12px;transition:border-color .16s,background .16s}",
			".dshto_card:hover{border-color:var(--dsw-alias-label-dimmed)}",
			".dshto_card.dshto_cardOpen{background:var(--dsw-alias-bg-layer-2);border-color:var(--dsw-alias-label-dimmed)}",
			".dshto_header{appearance:none;width:100%;font:inherit;color:inherit;text-align:left;cursor:pointer;background:0 0;border:0;border-radius:12px;align-items:center;gap:12px;padding:14px 16px;display:flex}",
			".dshto_header:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px}",
			".dshto_headText{flex-direction:column;flex:1;gap:4px;min-width:0;display:flex}",
			".dshto_name{color:var(--dsw-alias-label-primary);font-size:15px;font-weight:600;line-height:1.4}",
			".dshto_description{color:var(--dsw-alias-label-tertiary);font-size:13px;line-height:1.5}",
			".dshto_chevron{color:var(--dsw-alias-label-tertiary);flex:none;transition:transform .16s}",
			".dshto_chevronOpen{transform:rotate(180deg)}",
			".dshto_pending{white-space:nowrap;background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-label-secondary);border-radius:999px;flex:none;padding:1px 8px;font-size:11px;font-weight:500;line-height:17px}",
			".dshto_body{border-top:1px solid var(--dsw-alias-border-l2);margin:0 16px;padding-bottom:8px;display:flex;flex-direction:column;gap:10px}",
			".dshto_row{display:flex;align-items:center;gap:8px}",
			".dshto_rowLabel{width:110px;flex:none;font-size:13px;color:var(--dsw-alias-label-secondary)}",
			".dshto_select{flex:1;min-width:0;padding:6px 8px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2);background:transparent;color:inherit;font:inherit;font-size:13px}",
			".dshto_select:disabled{opacity:.5;cursor:default}",
			".dshto_bool{margin-top:2px}",
			".dshto_boolLabel{display:flex;align-items:center;gap:8px}",
			".dshto_boolText{font-size:13px;color:var(--dsw-alias-label-primary)}",
			".dshto_boolHint{color:var(--dsw-alias-label-tertiary);font-size:12px}",
			".dshto_readOnly{color:var(--dsw-alias-label-tertiary);margin:0;font-size:12px;line-height:1.5}",
			".dshto_footer{border-top:1px solid var(--dsw-alias-border-l2);justify-content:flex-end;align-items:center;gap:8px;padding:12px 0 4px;display:flex}",
			".dshto_saved{min-width:0;flex:1;margin:0;font-size:12px;line-height:1.5;color:var(--dsw-alias-state-success-primary)}",
			".dshto_failed{min-width:0;flex:1;margin:0;font-size:12px;line-height:1.5;color:var(--dsw-alias-label-error)}",
			".dshto_discard,.dshto_save{appearance:none;font:inherit;cursor:pointer;border:1px solid transparent;border-radius:8px;padding:5px 14px;font-size:13px;line-height:1.5}",
			".dshto_discard{border-color:var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary);background:0 0}",
			".dshto_discard:hover:not(:disabled){color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-label-dimmed)}",
			".dshto_save{background:var(--dsw-alias-label-primary);color:var(--dsw-alias-bg-layer-3)}",
			".dshto_discard:disabled,.dshto_save:disabled{opacity:.4;cursor:default}",
			".dshto_discard:focus-visible,.dshto_save:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}",
			// ---- Tab folder header action chrome (conversation.session.header.actions) ----
			// A trigger button + absolutely-positioned dropdown tree listing the current
			// session's child Tab sub-sessions. Self-contained glyphs/dots (no coupled
			// primitives import). Styled with the same --dsw-alias-* / --dsw-specific-* /
			// --dsw-shadow-* tokens the reference subagent catalog menu uses.
			".dshto_fld{position:relative;display:inline-flex}",
			".dshto_fldTrigger{appearance:none;font:inherit;cursor:pointer;color:var(--dsw-alias-label-tertiary);background:0 0;border:0;border-radius:6px;align-items:center;gap:3px;padding:3px 6px;font-size:12px;line-height:18px;display:inline-flex}",
			".dshto_fldTrigger:hover,.dshto_fldTrigger:focus-visible{color:var(--dsw-alias-label-secondary)}",
			".dshto_fldTrigger .dshto_fldChevron{transition:transform .12s}",
			".dshto_fldOpen .dshto_fldChevron{transform:rotate(180deg)}",
			".dshto_fldCount{font-weight:600;margin:0 3px}",
			".dshto_fldMenu{z-index:100;box-sizing:border-box;background:var(--dsw-specific-menu);--dsh-scrollbar-thumb:var(--dsw-alias-scrollbar-bg-l2);--dsh-scrollbar-thumb-hover:var(--dsw-alias-scrollbar-hover-l2);width:340px;max-width:min(400px,100vw - 32px);max-height:min(560px,100vh - 140px);box-shadow:var(--dsw-shadow-lv3);border-radius:12px;flex-direction:column;padding:4px;display:flex;position:absolute;top:calc(100% + 5px);right:0;overflow:auto;outline:none}",
			".dshto_fldRow{box-sizing:border-box;width:100%;min-height:38px;color:var(--dsw-alias-label-primary);text-align:left;cursor:pointer;background:0 0;border:0;border-radius:8px;outline:none;align-items:center;gap:8px;padding:5px 8px;font-size:13px;line-height:18px;display:flex;position:relative}",
			".dshto_fldRow:hover,.dshto_fldRow:focus-visible{background:var(--dsw-alias-interactive-bg-hover)}",
			".dshto_fldSpace,.dshto_fldDisclosure{flex:none;width:14px;height:18px;align-items:center;justify-content:center;display:inline-flex;color:var(--dsw-alias-label-tertiary)}",
			".dshto_fldDisclosure{appearance:none;background:0 0;border:0;cursor:pointer;padding:0;font-size:10px}",
			".dshto_fldDisclosure:hover{color:var(--dsw-alias-label-primary)}",
			".dshto_fldDot{flex:none;width:8px;height:8px;border-radius:50%;background:var(--dsw-alias-label-tertiary)}",
			".dshto_fldDot-running{background:var(--dsw-alias-state-business-primary)}",
			".dshto_fldDot-warn{background:var(--dsw-alias-state-warn-primary)}",
			".dshto_fldDot-done{background:var(--dsw-alias-state-success-primary)}",
			".dshto_fldLabel{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
			".dshto_fldMode{flex:none;font-size:11px;color:var(--dsw-alias-label-tertiary);white-space:nowrap}",
			".dshto_fldNode{min-width:0;position:relative}",
			".dshto_fldGroup{padding-left:14px;flex-direction:column;display:flex}",
			".dshto_fldEmpty{color:var(--dsw-alias-label-tertiary);font-size:13px;line-height:18px;padding:8px 12px}"
		].join("");

		/** Inject the card stylesheet once, mirroring the reference package's own inject-on-load behaviour. */
		function ensureCardCss() {
			if (typeof document === "undefined") return;
			if (document.querySelector("style[data-plugin-css=" + JSON.stringify(CSS_ID) + "]") !== null) return;
			const tag = document.createElement("style");
			tag.dataset.pluginCss = CSS_ID;
			tag.textContent = CARDF_CSS;
			(document.head || document.documentElement).appendChild(tag);
		}

		/** Minimal clsx-like class joiner for the few conditional chrome states. */
		function cx(...parts) {
			return parts.filter((p) => p || p === 0).join(" ");
		}

		// ---------------------------------------------------------------------
		// Model catalog (unchanged from the previous card).
		// ---------------------------------------------------------------------

		/** Extract provider/model refs from the Host llm-pi-ai settings section (fallback). */
		function availableModelsFromSettings(piAi) {
			const out = [];
			const providers = piAi && typeof piAi === "object" ? piAi.providers : void 0;
			for (const provider of Object.keys(providers || {})) {
				const def = providers[provider];
				const models = def && Array.isArray(def.models) ? def.models : [];
				for (const m of models) if (m && typeof m.id === "string") out.push(provider + "/" + m.id);
			}
			return out;
		}

		/**
		 * Reference the host model selector (Models page): the authoritative catalog
		 * is the host `llm.models` wire view (session-independent groups). Falls back
		 * to the settings section if the wire is unreachable.
		 */
		function fetchHostModels(api) {
			const models = api && api.llm && typeof api.llm.models === "function" ? api.llm.models : null;
			if (!models) return Promise.resolve([]);
			return Promise.resolve(models.call(api.llm, {})).then(
				(res) => {
					try {
						const groups = res && res.result && res.result.value ? res.result.value.groups : void 0;
						if (!Array.isArray(groups)) return [];
						const out = [];
						for (const g of groups) {
							const p = g.id;
							if (!p) continue;
							for (const m of g.models || []) if (m && typeof m.id === "string") out.push(p + "/" + m.id);
						}
						return [...new Set(out)];
					} catch {
						return [];
					}
				},
				() => [],
			);
		}

		/** Merge host catalog + settings fallback and append cli:* backends. */
		function allRefs(fromSettings, hostModels) {
			const set = new Set(fromSettings);
			for (const m of hostModels || []) set.add(m);
			for (const b of ["claude", "codex", "agy", "atomcode"]) set.add("cli:" + b);
			return [...set].sort();
		}

		/** Hook: fetch the host catalog on mount; stable `[]` plus settings until it lands. */
		function useHostModels(api, fallback) {
			const [list, setList] = react.useState(() => fallback());
			react.useEffect(() => {
				fetchHostModels(api).then((host) => {
					if (host.length) setList(allRefs(fallback(), host));
				});
			}, []);
			return list;
		}

		/**
		 * A staged save form over the `tab-orchestrator` namespace, honouring the
		 * CardShell semantics the reference `PluginCard` chrome expects
		 * (available/writable/dirty/invalid/saving/failed). Edits are staged in
		 * local maps and only written to the scope on Save; Discard drops them.
		 */
		function useStagedForm() {
			const [draftRoles, setDraftRoles] = react.useState({}); // role -> model, touched roles only
			const [draftBools, setDraftBools] = react.useState({}); // field -> boolean|undefined (undefined = keep)
			const [saving, setSaving] = react.useState(false);
			const [failed, setFailed] = react.useState(false);
			const dirty = Object.keys(draftRoles).length > 0 || Object.keys(draftBools).length > 0;

			const stageRole = (role, model) =>
				setDraftRoles((prev) => {
					const next = { ...prev };
					if (model === "" || model == null) next[role] = "";
					else next[role] = model;
					return next;
				});
			const stageBool = (field, value) =>
				setDraftBools((prev) => ({ ...prev, [field]: value }));
			const discard = () => {
				setDraftRoles({});
				setDraftBools({});
				setFailed(false);
			};
			return { draftRoles, draftBools, dirty, saving, failed, stageRole, stageBool, discard, setSaving, setFailed };
		}

		/**
		 * One collapsible card inside Settings → Plugins → configurable. The header
		 * is a toggle button matching the reference `PluginCard`: name + description
		 * + rotating chevron, an "未保存" pill while staged edits are pending, and a
		 * body that only renders while expanded (readOnly notice + six role selects
		 * + three feature toggles + the Save/Discard footer).
		 */
		function TabOrchestratorCard(props) {
			const { scope, modelScope, api } = props;
			const snap = react.useSyncExternalStore((cb) => scope.subscribe(cb), () => scope.getSnapshot());
			const value = snap.value || {};
			const readOnly = !snap.writable;
			const roles = [...new Set([...ROLES, ...Object.keys(value.models || {})])];
			const modelSnap = react.useSyncExternalStore((cb) => modelScope.subscribe(cb), () => modelScope.getSnapshot());
			const fromSettings = () => allRefs(availableModelsFromSettings(modelSnap.value));
			const models = useHostModels(api, fromSettings);

			const [open, setOpen] = react.useState(false);
			const form = useStagedForm();
			const [saved, setSaved] = react.useState(false);
			react.useEffect(() => {
				if (!saved) return;
				const t = setTimeout(() => setSaved(false), 1600);
				return () => clearTimeout(t);
			}, [saved]);

			// Build the merged next-models from committed value + staged role edits.
			const stagedRoleFor = (role) => {
				if (Object.prototype.hasOwnProperty.call(form.draftRoles, role)) return form.draftRoles[role];
				return value.models ? value.models[role] : void 0;
			};
			const stagedBoolFor = (field) => {
				if (Object.prototype.hasOwnProperty.call(form.draftBools, field)) return form.draftBools[field];
				return value[field] !== false;
			};

			const save = () => {
				if (form.saving) return;
				form.setSaving(true);
				form.setFailed(false);
				const writes = [];
				if (Object.keys(form.draftRoles).length > 0) {
					const nextModels = { ...(value.models || {}) };
					for (const role of Object.keys(form.draftRoles)) {
						const m = form.draftRoles[role];
						if (m) nextModels[role] = m;
						else delete nextModels[role];
					}
					writes.push(() => scope.set("models", nextModels));
				}
				for (const field of Object.keys(form.draftBools)) {
					writes.push(() => scope.set(field, form.draftBools[field]));
				}
				Promise.all(writes.map((w) => Promise.resolve().then(w)))
					.then(() => {
						form.discard();
						form.setSaving(false);
						form.setFailed(false);
						setSaved(true);
					})
					.catch(() => {
						form.setSaving(false);
						form.setFailed(true);
					});
			};

			const header = react.createElement(
				"button",
				{
					type: "button",
					key: "header",
					className: "dshto_header",
					"aria-expanded": open,
					"aria-label": (open ? "收缩" : "展开") + ": Tab Orchestrator",
					onClick: () => setOpen(!open)
				},
				react.createElement(
					"span",
					{ className: "dshto_headText" },
					react.createElement("span", { className: "dshto_name" }, "Tab Orchestrator"),
					react.createElement("span", { className: "dshto_description" }, "每个角色的 subagent 默认模型，以及功能开关")
				),
				form.dirty
					? react.createElement("span", { key: "pending", className: "dshto_pending" }, "未保存")
					: null,
				react.createElement(
					"span",
					{ key: "chevron", className: cx("dshto_chevron", open && "dshto_chevronOpen"), style: { fontSize: 14, lineHeight: 1 } },
					"▾"
				)
			);

			const roleRows = roles.map((role) => {
				const current = stagedRoleFor(role);
				return react.createElement(
					"div",
					{ key: role, className: "dshto_row" },
					react.createElement("span", { className: "dshto_rowLabel" }, role),
					react.createElement(
						"select",
						{
							className: "dshto_select",
							disabled: readOnly,
							value: current || "",
							onChange: (e) => form.stageRole(role, e.target.value)
						},
						react.createElement("option", { value: "" }, "(harness 默认)"),
						models.map((m) => react.createElement("option", { key: m, value: m }, m))
					)
				);
			});

			const boolRows = BOOLS.map((b) => {
				const on = stagedBoolFor(b.field);
				return react.createElement(
					"div",
					{ key: b.field, className: "dshto_bool" },
					react.createElement(
						"label",
						{ className: "dshto_boolLabel" },
						react.createElement("input", {
							type: "checkbox",
							disabled: readOnly,
							checked: on,
							onChange: (e) => form.stageBool(b.field, e.target.checked)
						}),
						react.createElement("span", { className: "dshto_boolText" }, b.label),
						b.hint ? react.createElement("span", { className: "dshto_boolHint" }, "— " + b.hint) : null
					)
				);
			});

			const status =
				form.failed
					? react.createElement("p", { key: "failed", className: "dshto_failed", role: "status" }, "保存失败，请重试")
					: saved
						? react.createElement("p", { key: "saved", className: "dshto_saved", role: "status" }, "已保存")
						: null;

			const body = react.createElement(
				"div",
				{ key: "body", className: "dshto_body" },
				readOnly
					? react.createElement("p", { key: "ro", className: "dshto_readOnly", role: "status" }, "当前不可写（内存/只读模式），控件已禁用。")
					: null,
				roleRows,
				boolRows,
				react.createElement(
					"div",
					{ key: "footer", className: "dshto_footer" },
					status,
					react.createElement(
						"button",
						{ key: "discard", type: "button", className: "dshto_discard", disabled: !form.dirty || form.saving, onClick: form.discard },
						"放弃修改"
					),
					react.createElement(
						"button",
						{ key: "save", type: "button", className: "dshto_save", disabled: !form.dirty || form.saving, onClick: save },
						form.saving ? "保存中…" : "保存"
					)
				)
			);

			// Collapse away a pending saved/flash state once the header closes so the
			// footer feedback cannot linger invisibly.
			react.useEffect(() => {
				if (saved && !open) setSaved(false);
			}, [open, saved]);

			return react.createElement(
				"li",
				{ "data-role": "tab-orchestrator-card", className: cx("dshto_card", open && "dshto_cardOpen") },
				header,
				open ? body : null
			);
		}

		// ---------------------------------------------------------------------
		// Tab Folder panel — a `conversation.session.header.actions` action on the
		// main session. It lists that session's child Tab sub-sessions (spawned by
		// spawn_tab) as an expandable/collapsible tree: disclosure triangles,
		// a status dot, and `displayTitle` labels. Clicking a row opens the child.
		//
		// DATA SOURCE (no host call): the client `ctx.sessions` service — a reactive
		// snapshot store (`sessions.list`) carrying `{ byId, ids, current }`. The
		// plugin's Tabs are full sessions whose `parentId === currentSessionId`;
		// they are NOT `origin:'subagent'`, so they never appear in the subagent
		// catalog — this panel is exactly why we surface them ourselves.
		// ---------------------------------------------------------------------

		/** Derive the small status-dot colour class for one child row. */
		function tabDotClass(child) {
			if (child.pendingInteraction) return "dshto_fldDot-warn"; // amber: blocked waiting on the user
			if (child.running) return "dshto_fldDot-running"; // blue/ongoing
			if (child.completed) return "dshto_fldDot-done"; // green: finished
			return ""; // gray idle
		}

		/**
		 * Render the current (main) session's child Tabs. Self-contained: reads
		 * `sessions.list` through `useSyncExternalStore` and opens rows through
		 * `sessions.open(id)`. Recursion over `parentId` gives nested folder
		 * branches, each collapsed by default and expanded on its disclosure click.
		 */
		function TabFolderAction({ sessions, locale }) {
			const snap = react.useSyncExternalStore(
				(cb) => sessions.list.subscribe(cb),
				() => sessions.list.getSnapshot()
			);
			const byId = (snap && snap.byId) || {};
			const parentId = snap && snap.current;

			const [open, setOpen] = react.useState(false);
			const [expanded, setExpanded] = react.useState(() => new Set());
			const rootRef = react.useRef(null);

			const childrenOf = (id) => {
				if (!id) return [];
				const out = [];
				for (const key of Object.keys(byId)) {
					const row = byId[key];
					if (row && row.parentId === id) out.push(row);
				}
				return out;
			};

			const direct = parentId ? childrenOf(parentId) : [];
			const runningCount = direct.filter((c) => c.running).length;
			const total = direct.length;

			const closeAll = () => {
				setOpen(false);
				setExpanded(new Set());
			};

			const openChild = (id) => {
				sessions.open(id);
				closeAll();
			};

			// Close the menu on an outside pointerdown while it is open.
			react.useEffect(() => {
				if (!open) return;
				const onPointer = (event) => {
					if (event.target instanceof Node && !(rootRef.current && rootRef.current.contains(event.target))) setOpen(false);
				};
				document.addEventListener("pointerdown", onPointer);
				return () => document.removeEventListener("pointerdown", onPointer);
			}, [open]);

			const toggleBranch = (id, event) => {
				if (event) {
					event.preventDefault();
					event.stopPropagation();
				}
				setExpanded((cur) => {
					const next = new Set(cur);
					if (next.has(id)) next.delete(id);
					else next.add(id);
					return next;
				});
			};

			/** Render one row (and, when expanded, its own child rows). */
			const renderRow = (row, level) => {
				const own = childrenOf(row.id);
				const branchable = own.length > 0;
				const isExpanded = expanded.has(row.id);
				const dotClass = tabDotClass(row);
				// Optional lightweight mode/icon hint if our host prefixes `[Tab:mode]`.
				const modeMatch = /^\[([^\]]+)\]\s*/.exec(row.displayTitle || "");
				const modeLabel = modeMatch ? modeMatch[1] : "";

				const children = [];
				// Disclosure column: a chevron button for branchable rows, else a spacer.
				children.push(branchable
					? react.createElement("button", {
							key: "disc",
							type: "button",
							tabIndex: -1,
							className: "dshto_fldDisclosure",
							"aria-label": (isExpanded ? "收起" : "展开") + ": " + (row.displayTitle || row.id),
							onClick: (e) => toggleBranch(row.id, e),
							children: isExpanded ? "▾" : "▸"
						})
					: react.createElement("span", { key: "disc", className: "dshto_fldSpace" }, null));
				children.push(react.createElement("span", {
					key: "dot",
					className: cx("dshto_fldDot", dotClass)
				}, null));
				children.push(react.createElement("span", {
					key: "label",
					className: "dshto_fldLabel",
					title: row.displayTitle || row.id,
					children: row.displayTitle || row.id
				}));
				if (modeLabel) children.push(react.createElement("span", { key: "mode", className: "dshto_fldMode" }, modeLabel));

				return react.createElement(
					"div",
					{ key: "node", className: "dshto_fldNode" },
					react.createElement(
						"div",
						{
							role: "treeitem",
							tabIndex: 0,
							"aria-level": level,
							"aria-label": (row.displayTitle || row.id) + (isExpanded ? " 已展开" : ""),
							...(branchable ? { "aria-expanded": isExpanded } : {}),
							className: "dshto_fldRow",
							onClick: () => openChild(row.id),
							onKeyDown: (e) => {
								if (e.key === "Enter" || e.key === " ") {
									e.preventDefault();
									e.stopPropagation();
									openChild(row.id);
								}
							},
							children
						}
					),
					isExpanded && branchable
						? react.createElement(
								"div",
								{ key: "group", role: "group", className: "dshto_fldGroup" },
								own.map((c) => renderRow(c, level + 1))
							)
						: null
				);
			};

			const countLabel = total === 0
				? "0 tabs"
				: (runningCount === total ? total + " tabs" : runningCount + "✦/" + total + " tabs");

			return react.createElement(
				"div",
				{ ref: rootRef, className: cx("dshto_fld", open && "dshto_fldOpen") },
				react.createElement(
					"button",
					{
						type: "button",
						className: "dshto_fldTrigger",
						"aria-haspopup": "tree",
						"aria-expanded": open,
						"aria-label": locale && typeof locale === "object" && locale.t
							? locale.t("tab-orchestrator.folder.trigger", { count: total })
							: countLabel,
						onClick: () => setOpen(!open)
					},
					react.createElement("span", { className: "dshto_fldCount" }, "🌿"),
					react.createElement("span", { className: "dshto_fldCount" }, total),
					react.createElement("span", { key: "chevron", className: "dshto_fldChevron", children: "▾" })
				),
				open
					? react.createElement(
							"div",
							{ className: "dshto_fldMenu", role: "tree", "aria-label": "Tab 子会话" },
							total === 0
								? react.createElement("div", { className: "dshto_fldEmpty" }, "暂无子 Tab 会话")
								: direct.map((c, i) => renderRow(c, 1))
						)
					: null
			);
		}

		const inject = ["slots", "connection", "remote", "settingsScope", "sessions"];

		function apply(ctx) {
			ensureCardCss();
			const scope = ctx.settingsScope.bind({ namespace: NAMESPACE });
			const modelScope = ctx.settingsScope.bind({ namespace: MODEL_NS });
			const api = ctx.connection && ctx.connection.api;
			// Register a card in the Settings → Plugins → configurable tab, matching
			// the `settings.plugin.item` contract of @deepseek-ai/
			// dsh-client-ui-settings-plugins: a list entry with an `inject()` face.
			ctx.slots.inject("settings.plugin.item", () => ctx.slots.register({
				name: "settings.plugin.item",
				id: "tab-orchestrator",
				order: 100,
				locale: "@local/dsh-tab-orchestrator",
				inject: () => ({})
			}, (props) => react.createElement(TabOrchestratorCard, {
				scope,
				modelScope,
				api,
				...props
			})));
			// Tab Folder: a session header action listing the current (main) session's
			// child Tab sub-sessions. Mirrors the reference SubagentCatalogAction wiring
			// (`conversation.session.header.actions`, id "tab-orchestrator-folder").
			// The component is self-contained: it is handed `ctx.sessions` through a
			// closure and reads `sessions.list` directly (no host call).
			ctx.slots.inject("conversation.session.header.actions", () =>
				ctx.slots.register({
					name: "conversation.session.header.actions",
					id: "tab-orchestrator-folder",
					order: 20,
					locale: "@local/dsh-tab-orchestrator",
					inject: () => ({})
				}, (props) => react.createElement(TabFolderAction, {
					sessions: ctx.sessions,
					locale: ctx.locale,
					...props
				}))
			);
		}

		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	}
});
