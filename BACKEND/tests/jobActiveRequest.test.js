'use strict';

/**
 * Job Active Request reviewer rule (src/modules/jobActiveRequest/registerJobActiveRequestRoutes.js).
 */
const { canReviewRequests } = require('../src/modules/jobActiveRequest/registerJobActiveRequestRoutes');

describe('job active request reviewers', () => {
  test.each([['superadmin'], ['admin'], ['jms_supervisor'], ['JMS_Supervisor']])('%s can approve / reject', role => {
    expect(canReviewRequests({ role_code: role })).toBe(true);
  });

  test('role label JMS Supervisor also counts', () => {
    expect(canReviewRequests({ role_code: 'custom_x', role_label: 'JMS Supervisor' })).toBe(true);
  });

  test.each([['supervisor'], ['operator'], ['planner'], ['qc_supervisor'], ['']])('%s cannot approve', role => {
    expect(canReviewRequests({ role_code: role, role_label: role })).toBe(false);
  });

  test('no user cannot approve', () => {
    expect(canReviewRequests(null)).toBe(false);
  });
});
