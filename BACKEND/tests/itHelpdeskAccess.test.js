'use strict';

const check = global.test || require('node:test');
const assert = require('node:assert/strict');
const { mayRead } = require('../src/modules/itHelpdesk/itHelpdeskCore');

const user = { username: 'alex', factory_ids: [1], is_it: false, is_head: false };
const member = { ...user, username: 'lee', is_it: true, desks: ['it'] };
const head = { ...member, username: 'sam', is_head: true };
const ticket = { kind: 'ticket', factory_id: 1, raised_by: 'Alex' };
const task = { ...ticket, kind: 'task', assigned_to: 'LEE' };

check('Employees can read only their own public updates', () => {
  assert.equal(mayRead(user, ticket), true);
  assert.equal(mayRead(user, { ...ticket, raised_by: 'pat' }), false);
  assert.equal(mayRead(user, ticket, true), false);
  assert.equal(mayRead(member, ticket, true), true);
});

check('Factory access is required even for IT heads and assigned users', () => {
  for (const actor of [user, member, head]) {
    assert.equal(mayRead(actor, { ...ticket, factory_id: 2 }), false);
    assert.equal(mayRead(actor, { ...task, factory_id: 2 }), false);
  }
  assert.equal(mayRead({ ...head, factory_ids: [1, 2] }, { ...ticket, factory_id: 2 }), true);
});

check('Tasks are visible only to their current IT assignee and permitted heads', () => {
  assert.equal(mayRead(member, task), true);
  assert.equal(mayRead(head, task), true);
  assert.equal(mayRead(user, task), false);
  assert.equal(mayRead(member, { ...task, assigned_to: 'pat' }), false);
  assert.equal(mayRead({ ...member, is_it: false }, task), false);
});

check('Missing actors, missing factory IDs and unmapped accounts fail closed', () => {
  assert.equal(mayRead(null, ticket), false);
  assert.equal(mayRead(head, { ...ticket, factory_id: null }), false);
  assert.equal(mayRead({ ...member, factory_ids: [] }, ticket), false);
});

check('IT people see only their own desk; heads see both', () => {
  const sw = { ...ticket, raised_by: 'pat', desk: 'software' };
  assert.equal(mayRead(member, sw), false);
  assert.equal(mayRead({ ...member, desks: ['software'] }, sw), true);
  assert.equal(mayRead(head, sw), true);
  assert.equal(mayRead(member, { ...ticket, raised_by: 'pat' }), true);
});
