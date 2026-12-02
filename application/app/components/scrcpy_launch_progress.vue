<template>
    <div v-if="!current && active.length" class="fixed bottom-4 right-4 left-4 sm:left-auto z-40 flex flex-col items-end gap-2">
        <button v-for="launch in active" :key="launch.id" class="btn btn-primary text-white max-w-full h-auto min-h-10 py-2 whitespace-normal" @click="show_progress(launch.id)">
            <span v-if="spinning(launch)" class="startup-spinner inline-block h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-current border-t-transparent motion-reduce:animate-none" aria-hidden="true"></span>
            {{ $t(launch.phase === 'manual_unlock' ? launch.reason === 'screen_off_unavailable' ? 'launch_check_phone' : 'launch_manual_needed' : 'launch_startup') }}
        </button>
    </div>
    <dialog ref="launch_dialog" class="modal" aria-labelledby="scrcpy-launch-title" @cancel.prevent="hide_progress">
        <div class="modal-box min-w-0">
            <template v-if="current">
                <div class="flex items-center gap-4">
                    <span v-if="spinning(current)" class="startup-spinner inline-block h-8 w-8 shrink-0 animate-spin rounded-full border-[3px] border-current border-t-transparent text-primary motion-reduce:animate-none" aria-hidden="true"></span>
                    <h2 id="scrcpy-launch-title" class="font-bold text-xl text-white">{{ title }}</h2>
                </div>
                <div class="mt-4 space-y-3 break-words" role="status" aria-live="polite">
                    <p class="text-white">{{ step }}</p>
                    <p>{{ description }}</p>
                </div>
                <p v-if="current.error" class="text-error break-words mt-3" role="alert">{{ current.error }}</p>
                <p v-if="!current.finished" class="mt-4 opacity-50">{{ $t('launch_continue') }}</p>
                <div class="modal-action">
                    <button class="btn btn-primary text-white min-h-10 h-auto py-2" @click="hide_progress">{{ $t(current.finished ? 'close' : 'launch_hide') }}</button>
                </div>
            </template>
        </div>
    </dialog>
</template>

<style scoped>
dialog:not([open]) { display: none; }
</style>

<script>
export default {
    setup() { return useScrcpyLaunch(); },
    computed: {
        title() {
            if (this.current?.phase === 'manual_unlock') return this.$t(this.current.reason === 'screen_off_unavailable' ? 'launch_check_phone' : 'launch_manual_needed');
            return this.$t(this.current?.phase === 'error' ? 'launch_failed_title' : 'launch_starting_title');
        },
        step() {
            if (this.current?.reason === 'progress_unavailable') return this.$t('launch_progress_unavailable');
            if (this.current?.phase === 'manual_unlock' && this.current.reason === 'screen_off_unavailable') return this.$t('launch_screen_off_wait');
            const reason = {
                checking_unlock_configuration: 'launch_check_unlock', preparing_screen_control: 'launch_prepare_screen_control',
                preparing_private_entry: 'unlock_session_preparing', entering_password: 'unlock_session_unlocking',
                verifying_unlock: 'launch_verify_unlock', restoring_screen_off: 'launch_restore_screen_off',
            }[this.current?.reason];
            if (reason && ['preparing', 'unlocking'].includes(this.current?.phase)) return this.$t(reason);
            const key = {
                checking: 'launch_step_checking', preparing: 'launch_step_preparing',
                unlocking: 'launch_step_unlocking', manual_unlock: 'launch_step_manual',
                starting_mirror: 'launch_step_starting_mirror', ready: 'launch_step_ready',
                launched: 'launch_step_launched', closed: 'launch_step_closed', error: 'launch_step_error',
            }[this.current?.phase] || 'launch_step_waiting';
            return this.$t(key);
        },
        description() {
            if (this.current?.reason === 'progress_unavailable') return this.$t('launch_description_unavailable');
            if (this.current?.phase === 'manual_unlock') return this.$t({
                automatic_unlock_blocked: 'launch_manual_blocked', password_editor_unavailable: 'launch_manual_editor',
                device_state_unavailable: 'launch_manual_state', unsupported_unlock_state: 'launch_manual_unsupported',
                screen_off_unavailable: 'launch_manual_screen_off',
            }[this.current.reason] || 'launch_manual_default');
            const key = {
                checking: 'launch_description_checking', preparing: 'launch_description_preparing',
                unlocking: 'launch_description_unlocking', manual_unlock: 'launch_description_manual',
                starting_mirror: 'launch_description_starting_mirror', ready: 'launch_description_ready',
                launched: 'launch_description_launched', closed: 'launch_description_closed', error: 'launch_description_error',
            }[this.current?.phase];
            return key ? this.$t(key) : '';
        }
    },
    watch: { dialog_id() { this.sync_dialog(); } },
    mounted() { this.sync_dialog(); },
    methods: {
        spinning(launch) { return launch?.reason !== 'progress_unavailable' && ['checking', 'preparing', 'unlocking', 'starting_mirror'].includes(launch?.phase); },
        sync_dialog() {
            this.$nextTick(() => {
                const dialog = this.$refs.launch_dialog;
                if (!dialog) return;
                if (this.current && !dialog.open) dialog.showModal();
                else if (!this.current && dialog.open) dialog.close();
            });
        }
    }
}
</script>
