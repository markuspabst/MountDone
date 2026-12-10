import { MountDoneDb } from '../infra/db.ts';
import { Store } from '../infra/store.ts';
import { SyncEngine } from './syncEngine.ts';

/** App-wide singletons. Tests construct their own Store with a separate database. */
export const store = new Store(new MountDoneDb());
export const syncEngine = new SyncEngine(store);
