import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PermissionFlagsBits } from 'discord.js';
import { authorizeControl, isPublicCommand } from '../src/permissions.js';

function member({ userId = 'user-1', roleIds = [], manageGuild = false } = {}) {
  return {
    userId,
    roleIds,
    permissions: {
      has(flag) {
        return manageGuild && flag === PermissionFlagsBits.ManageGuild;
      }
    }
  };
}

describe('isPublicCommand', () => {
  it('allows /help without control permission', () => {
    assert.equal(isPublicCommand('help'), true);
    assert.equal(isPublicCommand('join'), false);
    assert.equal(isPublicCommand('status'), false);
  });
});

describe('authorizeControl', () => {
  it('allows configured user IDs', () => {
    const result = authorizeControl(member({ userId: '42' }), {
      allowedUserIds: ['42'],
      allowedRoleIds: []
    });
    assert.equal(result.ok, true);
  });

  it('allows configured role IDs', () => {
    const result = authorizeControl(member({ roleIds: ['role-dj'] }), {
      allowedUserIds: [],
      allowedRoleIds: ['role-dj']
    });
    assert.equal(result.ok, true);
  });

  it('falls back to ManageGuild when no allowlist is configured', () => {
    const denied = authorizeControl(member({ manageGuild: false }), {
      allowedUserIds: [],
      allowedRoleIds: []
    });
    const allowed = authorizeControl(member({ manageGuild: true }), {
      allowedUserIds: [],
      allowedRoleIds: []
    });
    assert.equal(denied.ok, false);
    assert.equal(allowed.ok, true);
  });

  it('rejects random members when an allowlist is configured', () => {
    const result = authorizeControl(member({ userId: 'rando', manageGuild: true }), {
      allowedUserIds: ['owner'],
      allowedRoleIds: ['dj']
    });
    assert.equal(result.ok, false);
    assert.match(result.reason, /not allowed/i);
  });
});
