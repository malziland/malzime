/* hilfsdatei.d.ts — public/foto-helfer-sw.js laeuft als Service Worker, nicht als
   Seite. Die mitgelieferten Typen kennen `self` nur als allgemeinen Worker;
   hier steht, was die Hilfsdatei darueber hinaus benutzt. */

interface WorkerGlobalScope {
  readonly clients: Clients;
  skipWaiting(): Promise<void>;
}

interface WorkerGlobalScopeEventMap {
  install: ExtendableEvent;
  activate: ExtendableEvent;
  fetch: FetchEvent;
}
