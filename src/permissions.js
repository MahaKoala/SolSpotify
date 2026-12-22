import { PermissionFlagsBits } from 'discord.js';

const PUBLIC_COMMANDS = new Set(['help']);

export function isPublicCommand(commandName) {
  return PUBLIC_COMMANDS.has(commandName);
}

function permissionHas(permissions, flag) {
  if (!permissions) return false;
  if (typeof permissions.has === 'function') return permissions.has(flag);
  try {
    return Boolean(BigInt(permissions) & BigInt(flag));
  } catch {
    return false;
  }
}

export function authorizeControl(actor, cfg) {
  const allowedUserIds = cfg.allowedUserIds ?? [];
  const allowedRoleIds = cfg.allowedRoleIds ?? [];
  const userId = actor?.userId;
  const roleIds = actor?.roleIds ?? [];

  if (allowedUserIds.length === 0 && allowedRoleIds.length === 0) {
    if (permissionHas(actor?.permissions, PermissionFlagsBits.ManageGuild)) {
      return { ok: true };
    }
    return {
      ok: false,
      reason: 'You are not allowed to control this bot. Ask a server manager, or set ALLOWED_USER_IDS / ALLOWED_ROLE_IDS.'
    };
  }

  if (userId && allowedUserIds.includes(userId)) return { ok: true };
  if (roleIds.some((roleId) => allowedRoleIds.includes(roleId))) return { ok: true };
  return { ok: false, reason: 'You are not allowed to control this bot.' };
}

export function actorFromInteraction(interaction) {
  const member = interaction.member;
  const roleIds = member?.roles?.cache
    ? [...member.roles.cache.keys()]
    : Array.isArray(member?.roles)
      ? member.roles
      : [];
  return {
    userId: interaction.user?.id,
    roleIds,
    permissions: member?.permissions ?? interaction.memberPermissions
  };
}
