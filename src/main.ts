import { registerServiceWorker } from './pwa/register-sw';
import { initKathaApp } from './ui/app-controller';

initKathaApp();
void registerServiceWorker();
