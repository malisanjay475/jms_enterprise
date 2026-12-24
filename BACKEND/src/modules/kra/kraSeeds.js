'use strict';

// Starting KRA templates for the IT & Business Systems team (approved 16-Dec-2026).
// "Load IT team templates" in kra.html creates them as drafts; they can be changed and
// must add up to 100 before they can be made active.

const behaviourRows = (sno) => [
  ['discipline', 'Discipline'],
  ['communication', 'Communication'],
  ['problem_solving', 'Problem Solving'],
  ['ownership', 'Ownership']
].map(([key, label]) => ({
  section: 'C', sno, category: 'Daily Activities', key_area: label,
  responsibility: `${label} (daily rating by reviewer)`, measurement: 'Stars 1–5 every working day',
  frequency: 'daily', input_type: 'behaviour', behaviour_key: key, marks: 1.25, is_daily_activity: true
}));

const row = (section, sno, category, keyArea, measurement, frequency, inputType, op, target, unit, marks, extra = {}) => ({
  section, sno, category, key_area: keyArea, responsibility: keyArea, measurement, frequency,
  input_type: inputType, target_op: op, target_num: target, target_unit: unit, marks, ...extra
});

const SE = 'A. Software Development';
const IT = 'B. IT Infrastructure & Team';

const IT_TEAM_TEMPLATES = [
  {
    code: 'SE-IT-HEAD',
    name: 'Senior Software Engineer & IT In-charge',
    role_title: 'Senior Software Engineer & IT In-charge',
    department: 'Information Technology & Business Systems',
    items: [
      row('A', '1', SE, 'Backend + API Development', 'Features delivered on time (all projects)', 'weekly', 'count', '>=', 2, 'features', 15, { target_value: '2–3 features' }),
      row('A', '2', SE, 'Frontend Development', 'Screens / modules delivered', 'weekly', 'count', '>=', 2, 'modules', 10),
      row('A', '3', SE, 'SQL & Database Management', 'Data accuracy', 'weekly', 'percent', '>=', 95, '%', 10),
      row('A', '4', SE, 'Testing & Bug Fixing', 'Bugs after release', 'weekly', 'percent', '<=', 5, '%', 10, { target_value: '< 5%' }),
      row('A', '5', SE, 'Integration & Automation', 'Integrations done', 'monthly', 'count', '>=', 2, 'integrations', 5),
      row('A', '6', SE, 'Project Delivery & Deployment', 'Milestones on time', 'monthly', 'percent', '>=', 90, '%', 5),
      row('A', '7', SE, 'Documentation & Reporting', 'Weekly report submitted (attach it)', 'weekly', 'file', null, 1, 'report', 5, { needs_proof: true, target_value: '1 report' }),
      row('B', '8', IT, 'IT Asset Register', '% of assets tagged and in the system', 'monthly', 'percent', '>=', 100, '%', 10, { target_value: '100% by 31-Mar-2027' }),
      row('B', '9', IT, 'System & Network Uptime', 'Uptime of systems and network', 'monthly', 'percent', '>=', 98, '%', 10),
      row('B', '10', IT, 'Team Performance', 'Average approved KRA score of the team', 'monthly', 'auto', '>=', 85, '%', 10, { auto_source: 'team.avg_kra' }),
      row('B', '11', IT, 'Backup, Security & IT Policy', '100% backup and 1 SOP a month', 'monthly', 'manager', null, null, null, 5, { target_value: '100% backup, 1 SOP' }),
      ...behaviourRows('12–15')
    ]
  },
  {
    code: 'JR-SE',
    name: 'Junior Software Engineer',
    role_title: 'Junior Software Engineer',
    department: 'Information Technology & Business Systems',
    items: [
      row('A', '1', 'Software', 'Module Implementation', 'Implementations done', 'monthly', 'count', '>=', 2, 'implementations', 20),
      row('A', '2', 'Software', 'User Training & Adoption', 'Active use of the module', 'monthly', 'percent', '>=', 90, '%', 15),
      row('A', '3', 'Software', 'Development Tasks', 'Tasks done on time (Project Tracker)', 'weekly', 'percent', '>=', 90, '%', 25),
      row('A', '4', 'Software', 'Software Support Queries', 'Queries closed within SLA (from the Software desk)', 'weekly', 'auto', '>=', 90, '%', 15, { auto_source: 'swq.sla_pct' }),
      row('A', '5', 'Software', 'Testing & Data Accuracy', 'Issues after go-live', 'weekly', 'percent', '<=', 5, '%', 10, { target_value: '< 5%' }),
      row('A', '6', 'Software', 'Documentation', 'Documents written (attach them)', 'monthly', 'count', '>=', 2, 'docs', 10, { needs_proof: true }),
      ...behaviourRows('7–10')
    ]
  },
  {
    code: 'IT-SUP',
    name: 'IT Support Engineer',
    role_title: 'IT Support Engineer',
    department: 'Information Technology & Business Systems',
    items: [
      row('A', '1', 'IT Support', 'Helpdesk Tickets', 'Tickets resolved within the helpdesk SLA (from IT Helpdesk)', 'weekly', 'auto', '>=', 90, '%', 30, { auto_source: 'it.sla_pct' }),
      row('A', '2', 'IT Support', 'Asset Tagging & Register', 'Assets tagged this week (until 100%)', 'weekly', 'count', '>=', 40, 'assets', 15),
      row('A', '3', 'IT Support', 'Preventive Maintenance', 'PM done ÷ PM planned', 'monthly', 'percent', '>=', 95, '%', 15),
      row('A', '4', 'IT Support', 'CCTV & Network Daily Check', 'Plants checked today (of 7)', 'daily', 'count', '>=', 7, 'plants', 15),
      row('A', '5', 'IT Support', 'Installation & New Joiner Setup', 'Done within 24 hours', 'weekly', 'percent', '>=', 95, '%', 10),
      row('A', '6', 'IT Support', 'Backup & Antivirus', 'Backups and antivirus up to date', 'weekly', 'percent', '>=', 100, '%', 10, { scoring: 'all_or_nothing' }),
      ...behaviourRows('7–10')
    ]
  }
];

module.exports = { IT_TEAM_TEMPLATES };
