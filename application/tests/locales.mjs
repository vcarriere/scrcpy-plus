import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { build } from "esbuild";
import { baseCompile } from "@intlify/message-compiler";

function messages(value, prefix = "", result = {}) {
    for (const [key, message] of Object.entries(value)) {
        const path = prefix ? `${prefix}.${key}` : key;
        if (message && typeof message === "object" && !Array.isArray(message)) messages(message, path, result);
        else result[path] = message;
    }
    return result;
}

function signature(message) {
    const ast = baseCompile(message, { onError(error) { throw error; } }).ast;
    const cases = ast.body.type === 1 ? ast.body.cases : [ast.body];
    return cases.map(branch => {
        const parameters = new Set();
        function visit(node) {
            if (!node || typeof node !== "object") return;
            if (node.type === 4) parameters.add(`named:${node.key}`);
            if (node.type === 5) parameters.add(`list:${node.index}`);
            if (node.type === 6) parameters.add(`linked:${node.modifier?.value || ""}:${node.key.value}`);
            for (const [key, value] of Object.entries(node)) {
                if (key === "loc") continue;
                if (Array.isArray(value)) value.forEach(visit);
                else if (value && typeof value === "object") visit(value);
            }
        }
        visit(branch);
        return [...parameters].sort();
    });
}

export function validate_locale(reference, translation) {
    const source = messages(reference), target = messages(translation);
    const errors = [];
    for (const key of Object.keys(source)) {
        if (!Object.hasOwn(target, key)) { errors.push(`${key}: missing translation`); continue; }
        if (typeof source[key] !== "string" || typeof target[key] !== "string" || !target[key].trim()) {
            errors.push(`${key}: expected a non-empty string`);
            continue;
        }
        try {
            const expected = signature(source[key]);
            const actual = signature(target[key]);
            const parameters = [...new Set(expected.flat())].sort();
            const allowed = new Set(expected.map(branch => JSON.stringify(branch)));
            if (actual.some(branch => !allowed.has(JSON.stringify(branch))) || JSON.stringify([...new Set(actual.flat())].sort()) !== JSON.stringify(parameters)) errors.push(`${key}: interpolation or linked-message mismatch`);
        } catch (error) {
            errors.push(`${key}: invalid message syntax (${error.message})`);
        }
        const tags = value => (value.match(/<\/?[a-z][^>]*>/gi) || []).map(tag => tag.replace(/\s+/g, " "));
        if (JSON.stringify(tags(source[key])) !== JSON.stringify(tags(target[key]))) errors.push(`${key}: HTML markup mismatch`);
        if ((source[key].match(/\n/g) || []).length !== (target[key].match(/\n/g) || []).length) errors.push(`${key}: newline mismatch`);
    }
    for (const key of Object.keys(target)) if (!Object.hasOwn(source, key)) errors.push(`${key}: unexpected translation key`);
    return errors;
}

const english = JSON.parse(await readFile(new URL("../i18n/locales/en.json", import.meta.url), "utf8"));
test("English messages have valid syntax", () => assert.deepEqual(validate_locale(english, english), []));
for (const locale of ["it", "ja"]) {
    test(`${locale} has every English key and matching message parameters`, async () => {
        const translation = JSON.parse(await readFile(new URL(`../i18n/locales/${locale}.json`, import.meta.url), "utf8"));
        assert.deepEqual(validate_locale(english, translation), []);
    });
}

test("validation rejects missing, extra, empty and non-string messages", () => {
    const errors = validate_locale({ missing: "Missing", empty: "Text", type: "Text" }, { empty: " ", type: 3, extra: "Unexpected" });
    assert.equal(errors.length, 4);
    assert.ok(errors.some(error => error.includes("missing translation")));
    assert.ok(errors.some(error => error.includes("unexpected translation key")));
});

test("validation detects changed named and list interpolation", () => {
    assert.equal(validate_locale({ message: "{name}: {0}" }, { message: "{nome}: {1}" }).length, 1);
    assert.deepEqual(validate_locale({ message: "{name}: {0}" }, { message: "{0} — {name}" }), []);
});

test("validation checks linked keys and modifiers", () => {
    assert.equal(validate_locale({ message: "@:label @.lower:title" }, { message: "@:other @.upper:title" }).length, 1);
});

test("validation rejects invalid message syntax", () => {
    assert.ok(validate_locale({ message: "Hello {name}" }, { message: "Ciao {name" }).some(error => error.includes("invalid message syntax")));
});

test("plural forms can vary by language but must retain the parameters in each form", () => {
    const source = { message: "{count} version | {count} versions" };
    assert.deepEqual(validate_locale(source, { message: "{count} 件" }), []);
    assert.ok(validate_locale(source, { message: "{count} versione | versioni" }).some(error => error.includes("interpolation")));
});

test("validation retains HTML markup and line breaks", () => {
    const source = { message: "<strong>{name}</strong>\nNext" };
    assert.deepEqual(validate_locale(source, { message: "<strong>{name}</strong>\n次へ" }), []);
    assert.equal(validate_locale(source, { message: "{name} 次へ" }).length, 2);
});

test("known install messages translate at the display boundary and native details stay intact", async () => {
    const bundle = await build({ entryPoints: [resolve("app/composables/scrcpy_release.ts")], bundle: true, write: false, format: "esm", platform: "browser", plugins: [{ name: "locale-native-boundary", setup(builder) {
        builder.onResolve({ filter: /^vue$|^@tauri-apps\/api\/core$/ }, args => ({ path: args.path, namespace: "locale-boundary" }));
        builder.onLoad({ filter: /.*/, namespace: "locale-boundary" }, args => ({ contents: args.path === "vue" ? 'export const reactive = value => value;' : 'export const invoke = () => { throw new Error("Native calls are not part of locale tests"); };' }));
    } }] });
    const { format_tool_install_message } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString("base64")}`);
    const keys = ["tool_error_restore_settings", "tool_error_install_busy", "tool_error_cache_selected_ready", "tool_error_no_build"];
    for (const locale of ["it", "ja"]) {
        const translation = JSON.parse(await readFile(new URL(`../i18n/locales/${locale}.json`, import.meta.url), "utf8"));
        for (const key of keys) {
            assert.equal(format_tool_install_message(english[key], name => translation[name]), translation[key]);
            assert.equal(format_tool_install_message("Error: " + english[key], name => translation[name]), "Error: " + translation[key]);
        }
    }
    const diagnostic = "Native detail: synthetic connection failed (5037).";
    assert.equal(format_tool_install_message(diagnostic, () => { throw new Error("Unknown diagnostics must not be translated"); }), diagnostic);
});
