/**
 * Site auth abstraction layer.
 * Delegates to DB or in-memory store based on hasTurso().
 * Follows the same pattern as sourceStore.ts.
 */

import { SiteUser } from "./types";
import {
  hasTurso,
  ensureDbInit,
  dbGetSiteUsers,
  dbGetSiteUserByUsername,
  dbAddSiteUser,
  dbRemoveSiteUser,
} from "./db";
import {
  memGetSiteUsers,
  memGetSiteUserByUsername,
  memAddSiteUser,
  memRemoveSiteUser,
} from "./siteAuth";
import { hashPassword, verifyPassword } from "./crypto";

export function hasPersistentSiteAuthStore(): boolean {
  return hasTurso();
}

export async function listSiteUsers(): Promise<Omit<SiteUser, "passwordHash" | "salt">[]> {
  let users: SiteUser[];
  if (hasTurso()) {
    await ensureDbInit();
    users = await dbGetSiteUsers();
  } else {
    users = memGetSiteUsers();
  }
  return users.map(({ username, createdAt }) => ({ username, createdAt }));
}

export async function addSiteUser(username: string, password: string): Promise<void> {
  const { hash, salt } = await hashPassword(password);
  const user: SiteUser = {
    username,
    passwordHash: hash,
    salt,
    createdAt: new Date().toISOString(),
  };

  if (hasTurso()) {
    await ensureDbInit();
    await dbAddSiteUser(user);
  } else {
    memAddSiteUser(user);
  }
}

export async function removeSiteUser(username: string): Promise<void> {
  if (hasTurso()) {
    await ensureDbInit();
    await dbRemoveSiteUser(username);
  } else {
    memRemoveSiteUser(username);
  }
}

function isOwner(username: string, password: string): boolean {
  const ownerUser = process.env.OWNER_USERNAME;
  const ownerPass = process.env.OWNER_PASSWORD;
  if (!ownerUser || !ownerPass) return false;
  return username === ownerUser && password === ownerPass;
}

async function findSiteUser(username: string): Promise<SiteUser | null> {
  if (!hasTurso()) return memGetSiteUserByUsername(username);
  await ensureDbInit();
  return dbGetSiteUserByUsername(username);
}

// The owner is checked first and without the database, so the owner can always
// sign in, even when the database is down. A database error for anyone else is
// thrown to the caller.
export async function validateSiteUser(username: string, password: string): Promise<boolean> {
  if (isOwner(username, password)) return true;
  const user = await findSiteUser(username);
  if (!user) return false;
  return verifyPassword(password, user.salt, user.passwordHash);
}

