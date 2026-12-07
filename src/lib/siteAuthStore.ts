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

export async function validateSiteUser(username: string, password: string): Promise<boolean> {
  // Check site users store first
  let user: SiteUser | null;
  if (hasTurso()) {
    await ensureDbInit();
    user = await dbGetSiteUserByUsername(username);
  } else {
    user = memGetSiteUserByUsername(username);
  }

  if (user) {
    return verifyPassword(password, user.salt, user.passwordHash);
  }

  // Fall back to owner credentials so the admin can always log in
  const ownerUser = process.env.OWNER_USERNAME;
  const ownerPass = process.env.OWNER_PASSWORD;
  if (ownerUser && ownerPass && username === ownerUser && password === ownerPass) {
    return true;
  }

  return false;
}

