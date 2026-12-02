<template>
  <NuxtLayout>
      <NuxtPage></NuxtPage>
      <version_change_confirmation />
      <scrcpy_launch_progress />
  </NuxtLayout>
</template>

<script setup>
const { setLocale } = useI18n()
setLocale(localStorage.getItem('scrcpyplus.locale') || 'en')

useHead({
  htmlAttrs: {
    'data-theme': 'scrcpyplus'
  }
})
</script>

<style>
/* Keep explicit smaller/taller actions and large reply-icon navigation. */
:root .btn:not(.h-6):not(.w-12):not(.min-h-12) {
  min-height: 2rem;
  height: auto;
  max-width: 100%;
  padding-top: 0.25rem;
  padding-bottom: 0.25rem;
  white-space: normal;
}

:root .input,
:root .select {
  min-height: 2rem;
  height: 2rem;
  line-height: 1.5;
  padding-top: 0;
  padding-bottom: 0;
}

:root .modal-action {
  flex-wrap: wrap;
}
</style>
