// Who is acting and when. Swappable so tests can be deterministic and a
// future multi-user build can plug in the signed-in user.

export interface ActorContext {
  userId: string;
  now: () => string; // ISO timestamp
  today: () => string; // YYYY-MM-DD
  uuid: () => string;
}

export const LOCAL_USER = 'local-user';

export const defaultContext: ActorContext = {
  userId: LOCAL_USER,
  now: () => new Date().toISOString(),
  today: () => new Date().toISOString().slice(0, 10),
  uuid: () => crypto.randomUUID(),
};
