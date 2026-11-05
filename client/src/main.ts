import { createApp } from 'vue';
import { createPinia } from 'pinia';
import App from './App.vue';
import router from './router';
import './assets/main.css';
import '@vuepic/vue-datepicker/dist/main.css';

const app = createApp(App);
app.use(createPinia());

// Initialize theme before mount to prevent flash
import { useThemeStore } from './stores/theme';
useThemeStore();

app.use(router);
app.mount('#app');
