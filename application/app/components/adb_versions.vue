<template>
    <div class="card bg-base-200 w-full mb-8" :aria-label="$t('adb_versions')">
        <div class="card-body min-w-0">
            <p class="card-title text-white">ADB</p>
            <p>{{ $t('tool_version_selected', { version: current || $t('tool_version_unknown') }) }}</p>
            <p>{{ $t('adb_versions_description') }}</p>
            <p>{{ $t('adb_sdk_download_before') }} <a href="https://developer.android.com/studio/terms" class="link link-primary" @click.prevent="terms">{{ $t('sdk_license_title') }}</a>. {{ $t('adb_sdk_download_after') }}</p>
            <p v-if="loading">{{ $t('loading') }}</p>
            <p v-if="error" class="text-error break-words" role="alert">{{ error }}</p>
            <p v-if="!loading && !versions.length">{{ $t('adb_versions_unavailable') }}</p>
            <div v-for="release in versions" :key="`${release.version}:${release.adb_path || ''}`" class="flex flex-wrap items-center justify-between gap-4" :data-adb-version="release.version">
                <div class="min-w-0 break-words">
                    <p class="text-lg">{{ release.version }}</p>
                    <p>{{ $t(release.compressed ? 'tool_kept_local_compressed' : release.adb_path ? 'tool_kept_local' : 'tool_available_download') }}</p>
                </div>
                <span v-if="active(release)" class="badge badge-primary text-white">{{ $t('using_this_version') }}</span>
                <button v-else class="btn btn-primary text-white max-w-full" :disabled="!!installation.busy" @click="select(release)">
                    <span>{{ installation.busy === release.version && installation.tool === 'adb' && installation.stage !== 'confirming'
                        ? installation.stage === 'restoring' ? $t('tool_restoring') : installation.stage === 'compacting' ? $t('tool_finishing') : $t('downloading')
                        : release.adb_path || release.compressed ? $t('tool_use_version') : $t('download_install') }}</span>
                </button>
            </div>
            <div class="flex flex-wrap items-center gap-4 mt-2">
                <button class="btn btn-primary text-white max-w-full" :disabled="loading || !!installation.busy" @click="compact">{{ $t('adb_cache_compress') }}</button>
                <p class="min-w-0">{{ $t('adb_cache_selected') }}</p>
            </div>
            <p v-if="cache_result" class="break-words" role="status">{{ cache_result }}</p>
            <p v-if="installation.tool === 'adb' && installation.error" class="text-error break-words" role="alert">{{ install_message(installation.error) }}</p>
            <p v-if="installation.tool === 'adb' && installation.preserved" role="status">{{ $t('install_custom_preserved') }}</p>
            <p v-if="installation.tool === 'adb' && installation.cache_warning" role="status">{{ install_message(installation.cache_warning) }}</p>
        </div>
    </div>
</template>

<script>
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
export default {
    setup() { return { installation: useToolInstallation() }; },
    data() { return { releases: [], installed: [], current: "", loading: true, error: "", cache_result: "", disposed: false, revision: 0 } },
    computed: {
        versions() {
            const versions = [...this.installed];
            for (const release of this.releases) {
                if (!versions.some(local => compare_tool_versions(local.version, release.version) === 0)) versions.push(release);
            }
            return versions.sort((first, second) => compare_tool_versions(second.version, first.version) || 0);
        }
    },
    beforeUnmount() { this.disposed = true; },
    mounted() { this.load(); },
    methods: {
        install_message(message) { return format_tool_install_message(message, key => this.$t(key)); },
        terms() { openUrl("https://developer.android.com/studio/terms"); },
        active(release) { this.revision; return !release.compressed && is_managed_adb(release.version, release.adb_path); },
        async load() {
            const results = await Promise.allSettled([
                invoke("get_tool_releases", { tool: "adb" }), invoke("get_installed_adb"), invoke("get_dependency_versions")
            ]);
            if (this.disposed) return;
            this.releases = results[0].status === 'fulfilled' && Array.isArray(results[0].value) ? results[0].value : [];
            this.installed = results[1].status === 'fulfilled' && Array.isArray(results[1].value) ? results[1].value : [];
            this.current = results[2].status === 'fulfilled' ? results[2].value.adb || "" : "";
            this.error = results[0].status === 'rejected' ? this.$t('tool_versions_fetch_failed', { tool: 'ADB' }) : "";
            if (results[1].status === 'rejected') this.error += ` ${this.$t('adb_versions_local_failed')}`;
            this.loading = false;
        },
        async select(release) {
            if (this.installation.busy) return;
            this.cache_result = "";
            try {
                const result = await install_adb_release(release.version, false, release.adb_path, release.compressed === true);
                if (this.disposed || result.skipped) return;
                this.revision++;
                await this.load();
            } catch {}
        },
        async compact() {
            if (this.loading || this.installation.busy) return;
            Object.assign(this.installation, { busy: "adb-cache", tool: "adb", stage: "compacting", error: "", preserved: false, skipped: "", cache_warning: "" });
            this.cache_result = "";
            try {
                try {
                    const result = await invoke("compact_adb_cache");
                    if (!this.disposed) this.cache_result = this.compression_result(result);
                } catch (error) {
                    this.installation.cache_warning = this.$t('adb_cache_failed', { error: String(error) });
                }
                try {
                    const installed = await invoke("get_installed_adb");
                    if (!this.disposed) this.installed = Array.isArray(installed) ? installed : [];
                } catch {
                    this.installation.cache_warning += `${this.installation.cache_warning ? ' ' : ''}${this.$t('adb_cache_refresh_failed')}`;
                }
            } finally {
                this.installation.busy = "";
                this.installation.stage = "";
            }
        },
        compression_result(result) {
            if (result?.skipped === 'running_server_path_unavailable') return this.$t('adb_cache_running_unknown');
            if (result?.reason === 'compression_not_supported_on_this_platform') return this.$t('adb_cache_unsupported');
            const results = Array.isArray(result?.results) ? result.results : [];
            const compressed = results.filter(item => item.compressed === true).length;
            const kept = results.filter(item => !item.compressed && item.reason !== 'selected_or_running');
            const remaining = Number.isInteger(result?.remaining) && result.remaining > 0 ? result.remaining : 0;
            let message = compressed ? this.$t('adb_cache_compressed', { count: compressed }, compressed) : this.$t(kept.length || remaining ? 'adb_cache_none_compressed' : 'adb_cache_none_needed');
            if (kept.length) message += ` ${this.$t('adb_cache_kept', { count: kept.length }, kept.length)}`;
            if (remaining) message += ` ${this.$t('adb_cache_remaining', { count: remaining }, remaining)}`;
            if (kept.some(item => item.error || item.reason === 'cleanup_failed_full_copy_restored')) this.installation.cache_warning = this.$t('adb_cache_partial');
            return message;
        }
    }
}
</script>
