<template>
    <section class="collapse collapse-arrow bg-base-300" :aria-label="$t('unlock_title')">
        <input type="checkbox" :aria-label="$t('unlock_show_controls')" />
        <div class="collapse-title text-white">{{ $t('unlock_title') }}</div>
        <div class="collapse-content space-y-3 min-w-0">
            <p>{{ $t('unlock_description') }}</p>
            <p v-if="!verified">{{ $t('unlock_select_device') }}</p>
            <template v-else>
                <div role="status" aria-live="polite" :aria-busy="busy === 'inspect'">
                    <p class="text-white">{{ $t('unlock_detected_method', { method: method_label }) }}</p>
                    <p v-if="observation?.user !== null && observation?.user !== undefined">{{ $t('unlock_android_user', { user: observation.user }) }}</p>
                    <p v-if="observation?.enrolled">{{ $t('unlock_saved_password') }}</p>
                    <p v-if="observation?.blocked && !['credential_record_unavailable', 'method_changed'].includes(observation.reason)" class="text-white">{{ $t('unlock_paused') }}</p>
                    <p v-else-if="observation?.enabled">{{ session_label }}</p>
                    <p v-if="reason_label">{{ reason_label }}</p>
                </div>
                <p v-if="observation && !password_supported">{{ unsupported_message }}</p>
                <button class="btn btn-primary text-white max-w-full min-h-10 h-auto py-2 whitespace-normal" :disabled="!adb_available || !!busy" @click="check()">
                    {{ $t(busy === 'inspect' ? 'unlock_checking' : 'unlock_check_method') }}
                </button>
                <template v-if="observation?.active">
                    <p>{{ $t('unlock_stop_hint') }}</p>
                    <button class="btn btn-primary text-white max-w-full min-h-10 h-auto py-2 whitespace-normal"
                        :disabled="(!!busy && busy !== 'inspect') || observation.state === 'stopping'" @click="stop_session">{{ $t(busy === 'stop' || observation.state === 'stopping' ? 'unlock_stopping' : 'unlock_stop_session') }}</button>
                </template>
                <template v-if="observation?.enrolled">
                    <label class="flex cursor-pointer">
                        <input type="checkbox" class="checkbox checkbox-primary shrink-0" :checked="observation.enabled"
                            :disabled="!adb_available || !!busy || observation.active || ((!password_supported || observation.reason === 'method_changed') && !observation.enabled)" @change="set_enabled($event.target.checked)" />
                        <span class="ml-2 text-white">{{ $t('unlock_enable') }}</span>
                    </label>
                    <div class="flex flex-wrap gap-2">
                        <button v-if="password_supported && !editing" class="btn btn-primary text-white max-w-full min-h-10 h-auto py-2 whitespace-normal" :disabled="!!busy || observation.active" @click="editing = true">{{ $t('unlock_replace_password') }}</button>
                        <button class="btn btn-primary text-white max-w-full min-h-10 h-auto py-2 whitespace-normal" :disabled="!!busy || !adb_available || observation.active" @click="remove()">{{ $t('unlock_remove_password') }}</button>
                    </div>
                </template>
                <form v-if="password_supported && !observation.active && (!observation.enrolled || editing)" class="space-y-3" autocomplete="off" @submit.prevent="enroll">
                    <label class="block">
                        <span class="text-white">{{ $t('unlock_password') }}</span>
                        <input ref="password_field" v-model="password" type="password" autocomplete="new-password" spellcheck="false" autocapitalize="off"
                            class="input input-bordered w-full" minlength="4" maxlength="64" :disabled="!!busy" required />
                    </label>
                    <label class="block">
                        <span class="text-white">{{ $t('unlock_password_confirm') }}</span>
                        <input v-model="confirmation" type="password" autocomplete="new-password" spellcheck="false" autocapitalize="off"
                            class="input input-bordered w-full" minlength="4" maxlength="64" :disabled="!!busy" required />
                    </label>
                    <p>{{ $t('unlock_password_help') }}</p>
                    <div class="flex flex-wrap gap-2">
                        <button type="submit" class="btn btn-primary text-white max-w-full min-h-10 h-auto py-2 whitespace-normal" :disabled="!!busy || !adb_available">{{ $t(busy === 'enroll' ? 'unlock_saving' : 'unlock_save_password') }}</button>
                        <button type="button" class="btn max-w-full min-h-10 h-auto py-2" :disabled="!!busy" @click="cancel">{{ $t('cancel') }}</button>
                    </div>
                </form>
                <p>{{ $t('unlock_private_entry') }}</p>
                <p>{{ $t('unlock_supported', { version: '5.0.1' }) }}</p>
            </template>
            <p v-if="error" class="text-error break-words" role="alert">{{ error }}</p>
        </div>
    </section>
</template>

<script>
import { invoke } from "@tauri-apps/api/core";
export default {
    props: ["device", "selection", "adb_available"],
    emits: ["updated"],
    data() {
        return { observation: null, password: "", confirmation: "", editing: false, busy: "", error: "", request: 0, timer: null, ready: false }
    },
    computed: {
        target() { return JSON.stringify([this.device, this.selection?.serial, this.selection?.transport_id, this.selection?.identity, this.selection?.adb_path, this.selection?.server_socket]); },
        verified() { return !!this.device && !!this.selection?.identity && this.selection.serial === this.device; },
        password_supported() { return this.verified && this.adb_available && this.observation?.method === "password" && this.observation.supported === true; },
        method_label() {
            const key = { password: 'unlock_method_password', pin: 'unlock_method_pin', pattern: 'unlock_method_pattern', none: 'unlock_method_none', unknown: 'unlock_method_unknown' }[this.observation?.method] || 'unlock_method_unknown';
            return this.$t(key);
        },
        unsupported_message() {
            if (["pin", "pattern"].includes(this.observation.method)) return this.$t('unlock_unsupported_type');
            if (this.observation.method === "none") return this.$t('unlock_unsupported_none');
            if (this.observation.method === "unknown") return this.$t('unlock_unsupported_unknown');
            return this.$t('unlock_unsupported_device');
        },
        session_label() {
            const key = {
                preparing: 'unlock_session_preparing', unlocking: 'unlock_session_unlocking',
                monitoring: 'unlock_session_monitoring', waiting: 'unlock_session_waiting',
                unavailable: 'unlock_session_unavailable', blocked: 'unlock_paused', stopping: 'unlock_session_stopping',
            }[this.observation?.state] || 'unlock_session_enabled';
            return this.$t(key);
        },
        reason_label() {
            const key = {
                credential_record_unavailable: 'unlock_reason_credential_record_unavailable', method_changed: 'unlock_reason_method_changed',
                screen_off_unavailable: 'unlock_reason_screen_off_unavailable', new_lock_episode: 'unlock_reason_new_lock_episode',
            }[this.observation?.reason];
            return key ? this.$t(key) : "";
        }
    },
    watch: {
        target() { this.reset(); this.check(); },
        adb_available(available) {
            const observation = this.observation?.active ? { ...this.observation, method: "unknown", supported: false, state: "unavailable" } : null;
            this.reset();
            if (!available && observation) this.apply(observation);
            if (available) this.check();
        }
    },
    mounted() { this.ready = true; this.check(); },
    beforeUnmount() { this.ready = false; this.reset(); },
    methods: {
        clear_password() { this.password = ""; this.confirmation = ""; },
        cancel() { this.clear_password(); this.editing = false; this.error = ""; },
        reset() {
            this.request++;
            clearTimeout(this.timer);
            this.timer = null;
            this.busy = "";
            this.observation = null;
            this.cancel();
        },
        apply(observation) {
            const methods = ["password", "pin", "pattern", "none", "unknown"];
            this.observation = {
                ...observation, method: methods.includes(observation?.method) ? observation.method : "unknown",
                supported: observation?.supported === true, enrolled: observation?.enrolled === true,
                enabled: observation?.enabled === true, blocked: observation?.blocked === true, active: observation?.active === true,
            };
            if (!this.password_supported || this.observation.active) { this.clear_password(); this.editing = false; }
            this.$emit("updated", this.observation);
        },
        schedule() {
            clearTimeout(this.timer);
            this.timer = null;
            if (this.ready && this.adb_available && this.verified && this.observation?.enabled) {
                this.timer = setTimeout(() => this.check(true), 5000);
            }
        },
        async check(background = false) {
            if (!this.ready || !this.verified || !this.adb_available || this.busy) return;
            if (background && (this.editing || this.password || this.confirmation)) { this.schedule(); return; }
            await this.perform("inspect", "inspect_unlock", { selection: { ...this.selection } });
        },
        async perform(action, command, args) {
            if (!this.ready || !this.verified || (!this.adb_available && action !== "stop") || (this.busy && !(action === "stop" && this.busy === "inspect"))) return;
            const request = ++this.request;
            const target = this.target;
            clearTimeout(this.timer);
            this.timer = null;
            this.busy = action;
            this.error = "";
            try {
                const observation = await invoke(command, args);
                if (!this.ready || request !== this.request || target !== this.target) return;
                this.apply(observation);
                if (action !== "inspect") this.cancel();
            } catch (e) {
                if (!this.ready || request !== this.request || target !== this.target) return;
                this.error = this.$t(action === "inspect" ? 'unlock_error_inspect' : action === "stop" ? 'unlock_error_stop' : 'unlock_error_save');
                if (action === "inspect") this.apply({ ...this.observation, method: "unknown", supported: false, state: "unavailable" });
                this.clear_password();
            } finally {
                if (request === this.request) { this.busy = ""; this.schedule(); }
                // Remove the local IPC copy as soon as the native request completes.
                if (Object.hasOwn(args, "password")) args.password = "";
                if (Object.hasOwn(args, "confirmation")) args.confirmation = "";
            }
        },
        async enroll() {
            if (!this.password_supported || this.busy || this.observation.active) return;
            if (!/^[\x20-\x7e]{4,64}$/.test(this.password)) { this.error = this.$t('unlock_password_invalid'); return; }
            if (this.password !== this.confirmation) { this.error = this.$t('unlock_password_mismatch'); return; }
            const args = { selection: { ...this.selection }, password: this.password, confirmation: this.confirmation };
            this.clear_password();
            await this.perform("enroll", "enroll_unlock", args);
        },
        async set_enabled(enabled) {
            if (!this.observation?.enrolled || this.observation.active || (enabled && (!this.password_supported || this.observation.reason === "method_changed"))) return;
            await this.perform("configure", "set_unlock_enabled", { selection: { ...this.selection }, enabled });
        },
        async remove() {
            if (!this.observation?.enrolled || this.observation.active) return;
            await this.perform("remove", "remove_unlock", { selection: { ...this.selection } });
        },
        async stop_session() {
            if (!this.observation?.active || this.observation.state === "stopping") return;
            await this.perform("stop", "stop_unlock_session", { selection: { ...this.selection } });
        }
    }
}
</script>
