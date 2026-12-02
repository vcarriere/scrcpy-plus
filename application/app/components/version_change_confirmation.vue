<template>
    <dialog ref="version_dialog" class="modal" aria-labelledby="version-change-title" @cancel="cancel" @close="cancel">
        <div class="modal-box min-w-0">
            <h2 id="version-change-title" class="font-bold text-lg">{{ $t(confirmation.downgrade ? 'version_downgrade_title' : 'version_change_title', { tool: name }) }}</h2>
            <p class="py-4 break-words">{{ confirmation.current === 'Unknown' ? $t('tool_version_unknown') : confirmation.current }} → {{ confirmation.target === 'Unknown' ? $t('tool_version_unknown') : confirmation.target }}</p>
            <p>{{ $t(confirmation.downgrade ? 'version_downgrade_warning' : 'version_change_unverified') }}</p>
            <p class="mt-2">{{ $t('version_change_auto', { tool: name }) }}</p>
            <div class="modal-action flex-wrap gap-2">
                <button class="btn" autofocus @click="answer(false)">{{ $t('cancel') }}</button>
                <button class="btn btn-primary text-white" @click="answer(true)">{{ $t(confirmation.downgrade ? 'version_downgrade_action' : 'tool_use_version') }}</button>
            </div>
        </div>
    </dialog>
</template>

<style scoped>
dialog:not([open]) {
    display: none;
}
</style>

<script>
export default {
    setup() {
        return { confirmation: useVersionConfirmation() };
    },
    computed: {
        name() { return this.confirmation.tool === 'adb' ? 'ADB' : 'scrcpy'; }
    },
    watch: {
        "confirmation.open"(open) {
            if (open && !this.$refs.version_dialog.open) this.$refs.version_dialog.showModal();
            else if (!open && this.$refs.version_dialog.open) this.$refs.version_dialog.close();
        }
    },
    beforeUnmount() { this.answer(false); },
    methods: {
        cancel() { if (this.confirmation.open) this.answer(false); },
        answer(confirmed) { answer_version_confirmation(confirmed); }
    }
}
</script>
