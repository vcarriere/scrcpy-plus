import { test, expect } from "@playwright/test";
import { readFile, mkdir } from "node:fs/promises";
import { mock } from "./fixtures.mjs";

const phone = { id: "device:locale-test", name: "Locale test phone", label: "Locale test phone", verified: true, routes: [{
    serial: "locale-test", state: "device", kind: "usb", transport_id: 1,
    selection: { serial: "locale-test", transport_id: 1, identity: "locale-test-identity", adb_path: "C:\\SCRCPY+\\adb.exe", server_socket: "tcp:localhost:5037" },
    info: { model: "Locale test phone", model_id: "synthetic", version: "17", sdk: "37", build: "synthetic", security_patch: "2026-11-01" },
}] };

for (const locale of ["it", "ja"]) {
    test(`${locale} covers version management, downgrade warnings, unlock forms and startup progress`, async ({ page }) => {
        const messages = JSON.parse(await readFile(new URL(`../../i18n/locales/${locale}.json`, import.meta.url), "utf8"));
        await mock(page, { inventory: [phone], advanced_adb: false, mirror_pending: true,
            launch_progress: { phase: "checking", reason: "checking_device", elapsed_ms: 20, finished: false },
            versions: { scrcpy_plus: "3.1.0", scrcpy: "5.0.1", adb: "37.0.3" },
            installed_adb: [{ version: "37.0.1", adb_path: "", compressed: true }],
        });
        await page.addInitScript(() => {
            const previous = window.__TAURI_INTERNALS__.invoke;
            window.__TAURI_INTERNALS__.invoke = async (command, args = {}) => {
                if (command === "inspect_unlock") return { method: "password", user: 0, supported: true, enrolled: false, enabled: false, blocked: false, active: false, state: "disabled", reason: "" };
                if (command === "compact_adb_cache") return { results: [{ version: "36.0.1", compressed: true }, { version: "36.0.2", compressed: true }], remaining: 1 };
                return previous(command, args);
            };
        });
        await page.route("https://api.github.com/repos/Genymobile/scrcpy/releases", route => route.fulfill({ json: [] }));
        await page.setViewportSize({ width: 380, height: 850 });
        await page.goto("/settings");
        await page.getByRole("combobox").selectOption(locale);
        await page.addStyleTag({ content: "html { font-size: 20px; }" });
        await page.getByRole("checkbox", { name: messages.advanced_setting, exact: true }).check();
        await page.evaluate(() => {
            const original = Storage.prototype.setItem;
            Storage.prototype.setItem = function(key, value) {
                if (key === "setting.auto_update_scrcpy") throw new Error("Synthetic storage failure");
                return original.call(this, key, value);
            };
            adb_test.restore_preference_storage = () => { Storage.prototype.setItem = original; };
        });
        await page.getByRole("checkbox", { name: messages.tool_auto_scrcpy, exact: true }).click();
        await expect(page.getByRole("checkbox", { name: messages.tool_auto_scrcpy, exact: true })).not.toBeChecked();
        await expect(page.getByRole("alert")).toHaveText(messages.tool_error_save_preference);
        await page.evaluate(() => adb_test.restore_preference_storage());
        await page.getByRole("button", { name: messages.manage_versions, exact: true }).click();
        const versions = page.locator(`[aria-label="${messages.adb_versions}"]`);
        await expect(versions).toBeVisible();
        await expect(versions.getByText(messages.tool_kept_local_compressed, { exact: true })).toBeVisible();
        await versions.getByRole("button", { name: messages.adb_cache_compress, exact: true }).click();
        await expect(versions.getByRole("status")).toContainText(locale === "it" ? "Compresse 2 versioni ADB non in uso." : "未使用の ADB バージョンを 2 件圧縮しました。");
        await expect(versions.getByRole("status")).toContainText(locale === "it" ? "Resta ancora 1 versione" : "残りは 1 件です");
        await versions.locator('[data-adb-version="37.0.1"]').getByRole("button", { name: messages.tool_use_version, exact: true }).click();
        const title = messages.version_downgrade_title.replace("{tool}", "ADB");
        const dialog = page.getByRole("dialog", { name: title, exact: true });
        await expect(dialog).toBeVisible();
        await expect(dialog).toContainText(messages.version_downgrade_warning);
        await expect(dialog).toContainText("37.0.3 → 37.0.1");
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await mkdir("../artifacts", { recursive: true });
        await page.screenshot({ path: `../artifacts/locale-${locale}-versions-preview.png`, animations: "disabled" });
        await dialog.getByRole("button", { name: messages.cancel, exact: true }).click();
        expect(await page.evaluate(() => adb_test.calls.filter(call => ["download_adb", "restore_adb", "activate_tool_paths"].includes(call.command)))).toEqual([]);
        await page.locator('a[href="/settings"]').click();
        await page.locator('a[href="/"]').click();
        await page.getByRole("checkbox", { name: messages.unlock_show_controls, exact: true }).check();
        const unlock = page.getByRole("region", { name: messages.unlock_title, exact: true });
        await expect(unlock.getByText(messages.unlock_detected_method.replace("{method}", messages.unlock_method_password), { exact: true })).toBeVisible();
        await expect(unlock.getByText(messages.unlock_android_user.replace("{user}", "0"), { exact: true })).toBeVisible();
        await unlock.getByLabel(messages.unlock_password, { exact: true }).fill("synthetic one");
        await unlock.getByLabel(messages.unlock_password_confirm, { exact: true }).fill("synthetic two");
        await unlock.getByRole("button", { name: messages.unlock_save_password, exact: true }).click();
        await expect(unlock.getByRole("alert")).toHaveText(messages.unlock_password_mismatch);
        await page.getByRole("button", { name: messages.start, exact: true }).click();
        await expect(page.getByText(messages.launch_starting_action, { exact: true })).toHaveCount(1);
        const progress = page.getByRole("dialog", { name: messages.launch_starting_title, exact: true });
        await expect(progress).toBeVisible();
        await expect(progress.getByText(messages.launch_step_checking, { exact: true })).toBeVisible();
        await expect(progress.getByRole("button", { name: messages.launch_hide, exact: true })).toBeVisible();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await page.screenshot({ path: `../artifacts/locale-${locale}-startup-preview.png`, animations: "disabled" });
        await page.evaluate(() => adb_test.finish_mirror());
    });
}
