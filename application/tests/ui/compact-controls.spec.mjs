import { test, expect } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { mock } from "./fixtures.mjs";

const paths = {
    scrcpy_path: "C:\\Synthetic Tools\\" + "Long folder name\\".repeat(6) + "scrcpy.exe",
    adb_path: "C:\\Synthetic Tools\\platform-tools\\adb.exe",
};

async function settled(page) {
    await page.evaluate(async () => {
        await document.fonts.ready;
        // Measure the resting layout, after DaisyUI's finite button-pop and
        // press transitions. Infinite progress spinners must not hold this wait.
        for (let pass = 0; pass < 2; pass++) {
            const animations = document.getAnimations().filter(animation => {
                const target = animation.effect?.target;
                return target instanceof Element && target.closest(".btn, .input, .select")
                    && Number.isFinite(animation.effect.getComputedTiming().endTime);
            });
            await Promise.allSettled(animations.map(animation => animation.finished));
            await new Promise(resolve => requestAnimationFrame(resolve));
        }
    });
}

async function settings(page, { width = 600, scaled = false, language = "en" } = {}) {
    await page.setViewportSize({ width, height: 800 });
    await mock(page, { advanced_adb: true, saved_paths: paths });
    await page.goto("/");
    if (scaled) await page.addStyleTag({ content: "html { font-size: 20px; }" });
    const reference = await page.getByRole("button", { name: "Connect Wirelessly", exact: true }).evaluate(button => {
        const style = getComputedStyle(button);
        return { minimum: parseFloat(style.minHeight), color: style.color, background: style.backgroundColor };
    });
    await page.getByRole("link", { name: "Settings", exact: true }).click();
    if (language !== "en") await page.getByRole("combobox").selectOption(language);
    await expect(page.locator("#scrcpy_path")).toHaveValue(paths.scrcpy_path);
    await settled(page);
    return reference;
}

async function fits(control) {
    return control.evaluate(element => {
        const box = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        const line = parseFloat(style.lineHeight);
        const padding = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
        return {
            height: box.height, width: box.width, client: element.clientHeight,
            required: Number.isFinite(line) ? line + padding : 0,
            left: box.left, right: box.right,
            color: style.color, background: style.backgroundColor,
        };
    });
}

for (const scenario of [
    { width: 600 },
    { width: 380 },
    { width: 380, scaled: true },
    { width: 380, scaled: true, language: "it" },
    { width: 380, scaled: true, language: "ja" },
]) {
    const name = `${scenario.width}px ${scenario.language || "en"}${scenario.scaled ? " larger text" : ""}`;
    test(`compact executable controls use Connect Wirelessly proportions at ${name}`, async ({ page }) => {
        const reference = await settings(page, scenario);
        const card = page.locator(".card").filter({ has: page.locator("#scrcpy_path") });
        for (const key of ["scrcpy_path", "adb_path"]) {
            const input = page.locator("#" + key);
            const field = await fits(input);
            expect(field.height).toBeCloseTo(reference.minimum, 1);
            expect(field.required).toBeLessThanOrEqual(field.client + 1);
            expect(field.left).toBeGreaterThanOrEqual(0);
            expect(field.right).toBeLessThanOrEqual(scenario.width);
            await expect(input).toHaveAttribute("title", paths[key]);
            await expect(input).toHaveAttribute("readonly", "");
            const row = input.locator("..");
            for (const button of await row.getByRole("button").all()) {
                const action = await fits(button);
                expect(action.height).toBeGreaterThanOrEqual(reference.minimum - 1);
                expect(action.height).toBeLessThanOrEqual(reference.minimum * 2);
                expect(action.required).toBeLessThanOrEqual(action.client + 1);
                expect(action.color).toBe(reference.color);
                expect(action.right).toBeLessThanOrEqual(scenario.width);
            }
            const browse = await fits(row.getByRole("button").first());
            expect(browse.background).toBe(reference.background);
        }
        const language = await fits(page.getByRole("combobox"));
        expect(language.height).toBeCloseTo(reference.minimum, 1);
        expect(language.required).toBeLessThanOrEqual(language.client + 1);
        const manage = await fits(card.locator('a[href="/scrcpy_manager"] button'));
        expect(manage.height).toBeGreaterThanOrEqual(reference.minimum - 1);
        expect(manage.height).toBeLessThanOrEqual(reference.minimum * 2);
        expect(manage.required).toBeLessThanOrEqual(manage.client + 1);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await mkdir("../artifacts", { recursive: true });
        await card.screenshot({ path: `../artifacts/compact-path-controls-${scenario.width}-${scenario.language || "en"}${scenario.scaled ? "-scaled" : ""}.png`, animations: "disabled" });
    });
}

test("compact path fields keep complete values and keyboard focus order", async ({ page }) => {
    await settings(page);
    const scrcpy = page.locator("#scrcpy_path");
    await scrcpy.focus();
    await scrcpy.press("Control+A");
    expect(await scrcpy.evaluate(input => input.selectionEnd - input.selectionStart)).toBe(paths.scrcpy_path.length);
    const row = scrcpy.locator("..");
    await scrcpy.press("Tab");
    await expect(row.getByRole("button", { name: "Browse", exact: true })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(row.getByRole("button", { name: "Reset", exact: true })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.locator("#adb_path")).toBeFocused();
    await expect(scrcpy).toHaveValue(paths.scrcpy_path);
    expect(await page.evaluate(() => adb_test.calls.some(call => ["activate_tool_paths", "exec_scrcpy", "run_scrcpy"].includes(call.command)))).toBe(false);
});

test("compact settings preserve the update button's toggle-matched height", async ({ page }) => {
    await settings(page);
    for (const size of [16, 20]) {
        await page.addStyleTag({ content: `html { font-size: ${size}px; }` });
        await settled(page);
        const toggle = await page.getByRole("checkbox", { name: "Automatically check for updates", exact: true }).boundingBox();
        const button = await page.getByRole("button", { name: "Check for updates", exact: true }).boundingBox();
        expect(button.height).toBeCloseTo(toggle.height, 1);
        expect(button.height).toBeCloseTo(size * 1.5, 1);
    }
});

async function compact_screen(page, minimum) {
    await settled(page);
    for (const button of await page.getByRole("button").all()) {
        const control = await button.evaluate(element => {
            const style = getComputedStyle(element);
            return { height: element.getBoundingClientRect().height, minimum: parseFloat(style.minHeight),
                scroll: element.scrollHeight, client: element.clientHeight,
                small: element.classList.contains("h-6"), navigation: element.classList.contains("w-12"), primary: element.classList.contains("min-h-12") };
        });
        if (control.small) expect(control.height).toBeCloseTo(minimum * 0.75, 1);
        else if (control.navigation || control.primary) expect(control.height).toBeGreaterThanOrEqual(minimum * 1.5 - 1);
        else {
            expect(control.minimum).toBeCloseTo(minimum, 1);
            expect(control.height).toBeGreaterThanOrEqual(minimum - 1);
            expect(control.height).toBeLessThanOrEqual(minimum * 3);
        }
        expect(control.scroll).toBeLessThanOrEqual(control.client + 1);
    }
    for (const input of await page.locator(".input:visible, .select:visible").all()) {
        const field = await fits(input);
        expect(field.height).toBeCloseTo(minimum, 1);
        expect(field.required).toBeLessThanOrEqual(field.client + 1);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}

for (const scenario of [
    { language: "en", width: 600, font: 16 },
    { language: "it", width: 380, font: 20 },
    { language: "ja", width: 380, font: 20 },
]) {
    test(`shared compact defaults cover ADB, unlock, wireless, config, and versions in ${scenario.language}`, async ({ page }) => {
        const messages = JSON.parse(readFileSync(`i18n/locales/${scenario.language}.json`, "utf8"));
        const serial = "synthetic-phone";
        await page.setViewportSize({ width: scenario.width, height: 800 });
        await mock(page, { advanced_adb: true,
            inventory: [{ id: "device:synthetic", name: serial, label: serial, verified: true, routes: [{ serial, state: "device", kind: "usb", transport_id: 1,
                selection: { serial, transport_id: 1, identity: "synthetic-phone-identity", adb_path: "C:\\Synthetic\\adb.exe", server_socket: "tcp:localhost:5037" },
                info: { model: serial, model_id: "synthetic", version: "17", sdk: "37", build: "synthetic", security_patch: "2026-11-01" } }] }],
            tool_releases: { adb: [{ version: "37.0.4" }] },
        });
        await page.addInitScript(() => {
            const invoke = window.__TAURI_INTERNALS__.invoke;
            window.__TAURI_INTERNALS__.invoke = (command, args = {}) => command === "inspect_unlock"
                ? Promise.resolve({ method: "password", user: 0, supported: true, enrolled: false, enabled: false, blocked: false, active: false, state: "disabled", reason: "" })
                : invoke(command, args);
        });
        await page.route("https://api.github.com/repos/Genymobile/scrcpy/releases", route => route.fulfill({ json: [{
            tag_name: "v5.0.1", prerelease: false, draft: false, assets: [{ name: "scrcpy-win64-v5.0.1.zip",
                browser_download_url: "https://github.com/Genymobile/scrcpy/releases/download/v5.0.1/scrcpy-win64-v5.0.1.zip" }],
        }] }));
        await page.goto("/settings");
        if (scenario.language !== "en") await page.getByRole("combobox").selectOption(scenario.language);
        const scale = () => page.addStyleTag({ content: `html { font-size: ${scenario.font}px; }` });
        const minimum = scenario.font * 2;
        await scale();
        await expect(page.locator(".text-3xl")).toHaveText(messages.settings);
        await expect(page.locator("#adb_path")).toBeVisible();
        await compact_screen(page, minimum);
        await page.getByRole("button", { name: messages.adb_stop, exact: true }).click();
        await expect(page.getByRole("dialog")).toBeVisible();
        await compact_screen(page, minimum);
        await page.getByRole("button", { name: messages.cancel, exact: true }).click();

        await page.goto("/");
        await scale();
        await expect(page.getByRole("button", { name: messages.start, exact: true })).toBeVisible();
        await page.getByRole("checkbox", { name: messages.unlock_show_controls, exact: true }).check();
        await expect(page.getByRole("region", { name: messages.unlock_title, exact: true }).locator('input[type="password"]')).toHaveCount(2);
        const display = page.locator(".collapse").filter({ has: page.getByText(messages.display_settings, { exact: true }) });
        await display.locator('input[type="checkbox"]').first().check();
        await page.getByRole("checkbox", { name: messages.record_screen, exact: true }).check();
        await compact_screen(page, minimum);
        const primary = await page.getByRole("button", { name: messages.start, exact: true }).boundingBox();
        const secondary = await page.getByRole("button", { name: messages.connect_wirelessly, exact: true }).boundingBox();
        expect(primary.height).toBeGreaterThanOrEqual(minimum * 1.5 - 1);
        expect(primary.height).toBeGreaterThan(secondary.height);
        await mkdir("../artifacts", { recursive: true });
        const config = page.locator(".card").filter({ has: page.getByRole("button", { name: messages.start, exact: true }) });
        await config.screenshot({ path: `../artifacts/compact-app-config-${scenario.language}.png`, animations: "disabled" });

        await page.goto("/wireless_setup");
        await scale();
        await expect(page.locator("#pair_code")).toBeVisible();
        await expect(page.locator(".text-3xl")).toHaveText(messages.wcs_title);
        await compact_screen(page, minimum);
        await page.getByRole("button", { name: messages.skip, exact: true }).click();
        await expect(page.locator("#connect_ip_port")).toBeVisible();
        await compact_screen(page, minimum);

        await page.goto("/scrcpy_manager");
        await scale();
        await expect(page.getByText("v5.0.1", { exact: true })).toBeVisible();
        await expect(page.locator('[data-adb-version="37.0.4"]')).toBeVisible();
        await compact_screen(page, minimum);
        expect(await page.evaluate(() => adb_test.calls.some(call => ["enroll_unlock", "run_scrcpy", "start_scrcpy", "download_adb", "download_scrcpy"].includes(call.command)))).toBe(false);
    });
}
