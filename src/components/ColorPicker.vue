<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { FOLDER_COLORS } from '../types';

const props = defineProps<{
  modelValue: string;
}>();

const emit = defineEmits<{
  (e: 'select', color: string): void;
  (e: 'close'): void;
}>();

const pickerRef = ref<HTMLElement | null>(null);

const normalizedCurrentColor = computed(() => props.modelValue.trim().toLowerCase());

function isSelectedColor(color: string): boolean {
  return color.toLowerCase() === normalizedCurrentColor.value;
}

function handleSelect(color: string): void {
  if (!isSelectedColor(color)) {
    emit('select', color);
  }
  emit('close');
}

function handlePointerDown(event: PointerEvent): void {
  const container = pickerRef.value;
  if (!container) return;
  const path = event.composedPath();
  if (!path.includes(container)) {
    emit('close');
  }
}

function handleKeyDown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.stopPropagation();
    emit('close');
  }
}

onMounted(() => {
  window.addEventListener('pointerdown', handlePointerDown, true);
  window.addEventListener('keydown', handleKeyDown, true);
});

onBeforeUnmount(() => {
  window.removeEventListener('pointerdown', handlePointerDown, true);
  window.removeEventListener('keydown', handleKeyDown, true);
});
</script>

<template>
  <div
    ref="pickerRef"
    class="gf-popover absolute left-0 top-full z-50 mt-1 grid w-max grid-cols-[repeat(4,22px)] gap-[6px] rounded-xl p-[8px]"
    role="listbox"
    aria-label="文件夹颜色"
    @click.stop
    @dblclick.stop
    @mousedown.stop
    @dragstart.stop.prevent
  >
    <button
      v-for="color in FOLDER_COLORS"
      :key="color"
      type="button"
      class="relative flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-full transition-transform duration-150 hover:scale-110 focus:outline-none"
      :style="{ backgroundColor: color }"
      :aria-selected="isSelectedColor(color)"
      @click.stop="handleSelect(color)"
    >
      <svg
        v-if="isSelectedColor(color)"
        viewBox="0 0 24 24"
        class="h-[13px] w-[13px] fill-current text-[#1F1F1F]"
        aria-hidden="true"
      >
        <path
          d="M9.55 18.2a.98.98 0 0 1-.71-.29l-4.55-4.55a.996.996 0 1 1 1.41-1.41l3.85 3.84 8.75-8.75a.996.996 0 1 1 1.41 1.41l-9.45 9.46a.98.98 0 0 1-.71.29Z"
        />
      </svg>
    </button>
  </div>
</template>