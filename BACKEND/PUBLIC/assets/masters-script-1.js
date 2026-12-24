    // ... existing scripts ...

    // clearStdActual REMOVED
    let mouldMode = 'edit';
    const mouldFields = [
      'mould_number', 'mould_name', 'std_wt_kg', 'runner_weight',
      'primary_machine', 'secondary_machine', 'labour_job_machine',
      'moulding_sqn', 'consumption_ratio_qty', 'tonnage', 'no_of_cav', 'cycle_time', 'pcs_per_hour',
      'target_pcs_day', 'material', 'manpower', 'operator_activities', 'sfg_std_packing', 'sfg_bag_type', 'sfg_bag_size',
      'sfg_label_print', 'std_volume_cap'
    ];
    const mouldColumnTitles = {
      mould_number: 'MOULD NUMBER',
      mould_name: 'MOULD NAME',
      std_wt_kg: 'STD WT (KG)',
      runner_weight: 'RUNNER WEIGHT',
      primary_machine: 'PRIMARY MACHINE',
      secondary_machine: 'SECONDARY MACHINE',
      labour_job_machine: 'LABOUR JOB MACHINE',
      moulding_sqn: 'MOULDING SQN.',
      consumption_ratio_qty: 'CONSUMPTION RATIO(QTY)',
      tonnage: 'TONNAGE',
      no_of_cav: 'NO OF CAV',
      cycle_time: 'CYCLE TIME',
      pcs_per_hour: 'PCS/HOUR',
      target_pcs_day: 'TARGET PCS/DAY',
      material: 'MATERIAL',
      manpower: 'MANPOWER',
      operator_activities: 'OPERATOR ACTIVITIES',
      sfg_std_packing: 'SFG STD PACKING',
      sfg_bag_type: 'SFG BAG TYPE',
      sfg_bag_size: 'SFG BAG SIZE',
      sfg_label_print: 'SFG LABEL PRINT',
      std_volume_cap: 'STD VOLUME CAP.'
    };
    const orjrWiseSummaryColumns = [
      'or_jr_no', 'jr_date', 'our_code', 'bom_type', 'jr_item_name', 'jr_qty', 'uom',
      'mould_no', 'mould', 'mould_item_qty', 'tonnage', 'machine', 'cycle_time', 'cavity'
    ];
    const orjrWiseSummaryTitles = {
      or_jr_no: 'OR/JR No',
      jr_date: 'JR Date',
      our_code: 'Our Code',
      bom_type: 'BomType',
      jr_item_name: 'JR Item Name',
      jr_qty: 'JR Qty',
      uom: 'UOM',
      mould_no: 'Mould No',
      mould: 'Mould',
      mould_item_qty: 'Mould Item Qty',
      tonnage: 'Tonnage',
      machine: 'Machine',
      cycle_time: 'Cycle Time',
      cavity: 'Cavity'
    };
    const orjrWiseDetailColumns = [
      'or_jr_no', 'jr_date', 'our_code', 'bom_type', 'jr_item_name', 'jr_qty', 'uom',
      'mould_item_code', 'mould_item_name', 'mould_no', 'mould', 'mould_item_qty',
      'tonnage', 'machine', 'cycle_time', 'cavity'
    ];
    const orjrWiseDetailTitles = {
      or_jr_no: 'OR/JR No',
      jr_date: 'JR Date',
      our_code: 'Our Code',
      bom_type: 'BomType',
      jr_item_name: 'JR Item Name',
      jr_qty: 'JR Qty',
      uom: 'UOM',
      mould_item_code: 'Mold Item Code',
      mould_item_name: 'Mold Item Name',
      mould_no: 'Mould No',
      mould: 'Mould',
      mould_item_qty: 'Mould Item Qty',
      tonnage: 'Tonnage',
      machine: 'Machine',
      cycle_time: 'Cycle Time',
      cavity: 'Cavity'
    };
    const jcDetailColumns = [
      'or_jr_no', 'jr_date', 'jc_no', 'jc_id', 'jc_date', 'jc_qty', 'our_code', 'bom_type',
      'jr_item_name', 'jr_qty', 'uom', 'plan_date', 'plan_qty', 'mould_item_code', 'mould_item_name',
      'mould_no', 'mould', 'mould_item_qty', 'tonnage', 'machine', 'cycle_time', 'cavity'
    ];
    const jcDetailTitles = {
      or_jr_no: 'OR/JR No',
      jr_date: 'JR Date',
      jc_no: 'JC No',
      jc_id: 'JC ID',
      jc_date: 'JC Date',
      jc_qty: 'JC Qty',
      our_code: 'Our Code',
      bom_type: 'BomType',
      jr_item_name: 'JR Item Name',
      jr_qty: 'JR Qty',
      uom: 'UOM',
      plan_date: 'Plan Date',
      plan_qty: 'Plan Qty',
      mould_item_code: 'Mold Item Code',
      mould_item_name: 'Mold Item Name',
      mould_no: 'Mould No',
      mould: 'Mould',
      mould_item_qty: 'Mould Item Qty',
      tonnage: 'Tonnage',
      machine: 'Machine',
      cycle_time: 'Cycle Time',
      cavity: 'Cavity'
    };
    const boPlanningDetailColumns = [
      'or_jr_no', 'jr_date', 'our_code', 'bom_type', 'jr_item_name', 'jr_qty', 'uom',
      'plan_date', 'plan_qty', 'bo_item_code', 'bo_item_name', 'bo_uom', 'bo_item_qty', 'remarks_all'
    ];
    const boPlanningDetailTitles = {
      or_jr_no: 'OR/JR No',
      jr_date: 'JR Date',
      our_code: 'Our Code',
      bom_type: 'BomType',
      jr_item_name: 'JR Item Name',
      jr_qty: 'JR Qty',
      uom: 'UOM',
      plan_date: 'Plan Date',
      plan_qty: 'Plan Qty',
      bo_item_code: 'Bo Item Code',
      bo_item_name: 'Bo Item Name',
      bo_uom: 'Bo UOM',
      bo_item_qty: 'Bo Item Qty',
      remarks_all: 'Remarks'
    };
    const wipStockColumns = [
      'factory_name', 'stock_date', 'row_status', 'factory_unit', 'party_group', 'location_floor_dept',
      'item_code', 'item_name', 'job_no', 'job_date', 'ageing_period',
      'previous_stock_qty', 'current_stock_available_qty', 'current_live_qty', 'total_qty', 'uom',
      'remark_from_factory_unit', 'remark_from_ho_sales_team'
    ];
    const wipStockTitles = {
      stock_date: 'Stock Date',
      row_status: 'Row Status',
      factory_unit: 'Factory Unit',
      party_group: 'Party Group',
      location_floor_dept: 'Location/Floor/Dept',
      item_code: 'Item Code',
      item_name: 'Item Name',
      job_no: 'Job No.',
      job_date: 'Job Date',
      ageing_period: 'Ageing Period',
      previous_stock_qty: 'Previous Stock',
      current_stock_available_qty: 'Current Stock Available',
      current_live_qty: 'Current Live Qty',
      total_qty: 'Total Qty',
      uom: 'UOM',
      remark_from_factory_unit: 'Remark From Factory Unit',
      remark_from_ho_sales_team: 'Remark From HO/Sales Team'
    };
    const MACHINE_PROCESS_OPTIONS = ['Moulding', 'Tuffting', 'Printing'];

    function normalizeMachineProcessValue(value, fallback = 'Moulding') {
      const raw = String(value || '').trim();
      if (!raw) return fallback;
      const normalized = raw.toLowerCase().replace(/\s+/g, '');
      if (['moulding', 'molding'].includes(normalized)) return 'Moulding';
      if (['tuffting', 'tufting', 'tuf', 'tuft'].includes(normalized)) return 'Tuffting';
      if (['printing', 'print'].includes(normalized)) return 'Printing';
      if (['labourjob', 'laborjob', 'labour', 'labor'].includes(normalized)) return 'Labour Job';
      return fallback;
    }

    function getSelectedMachineProcessFilter() {
      const selected = document.getElementById('machineProcessFilter')?.value || '';
      return normalizeMachineProcessValue(selected, '');
    }

    function isPrintingMachineView() {
      return currentType === 'machines' && getSelectedMachineProcessFilter() === 'Printing';
    }

    function updateMachineSearchPlaceholder() {
      const filterSearch = document.getElementById('filterSearch');
      if (!filterSearch || currentType !== 'machines') return;
      filterSearch.placeholder = isPrintingMachineView()
        ? 'Machine number, vendor, model, machine type...'
        : 'Machine, process, building, line...';
    }

    function updateMachineModalProcessView(processValue) {
      const normalizedProcess = normalizeMachineProcessValue(processValue, 'Moulding');
      const standardFields = document.getElementById('machineStandardFields');
      const printingFields = document.getElementById('machinePrintingFields');
      const labourFields = document.getElementById('machineLabourFields');
      const machineLabel = document.getElementById('m_machine_label');
      const machineInput = document.getElementById('m_machine');

      if (machineLabel) machineLabel.textContent = normalizedProcess === 'Printing' ? 'Machine Number' : 'Machine Name';
      if (machineInput) {
        machineInput.placeholder = normalizedProcess === 'Printing' ? 'Enter machine number' : 'Enter machine name';
      }
      // Labour Job hides both standard and printing fields
      if (standardFields) standardFields.style.display = (normalizedProcess === 'Printing' || normalizedProcess === 'Labour Job') ? 'none' : 'block';
      if (printingFields) printingFields.style.display = normalizedProcess === 'Printing' ? 'block' : 'none';
      if (labourFields) {
        if (normalizedProcess === 'Labour Job') {
          labourFields.style.display = 'block';
          // Populate party dropdown if empty
          const partySelect = document.getElementById('m_labour_party_id');
          if (partySelect && partySelect.options.length <= 1) {
            JPSMS.api.get('/labour-parties').then(res => {
              if (res.ok) {
                (res.data || []).forEach(p => {
                  const opt = document.createElement('option');
                  opt.value = p.id;
                  opt.textContent = p.party_name;
                  partySelect.appendChild(opt);
                });
              }
            }).catch(() => {});
          }
          // Populate factory dropdown from allowedFactories global
          const factorySelect = document.getElementById('m_lj_factory_id');
          if (factorySelect && factorySelect.options.length <= 1 && window.allowedFactories && window.allowedFactories.length) {
            window.allowedFactories.forEach(f => {
              const opt = document.createElement('option');
              opt.value = f.id;
              opt.textContent = f.name || f.code || `Factory ${f.id}`;
              factorySelect.appendChild(opt);
            });
          }
        } else {
          labourFields.style.display = 'none';
        }
      }
    }

    function openMouldModal(mode, data) {
      if (!ensureSingleFactoryScope(mode === 'add' ? 'add moulds' : 'edit moulds')) return;
      mouldMode = mode;
      document.getElementById('mouldModal').style.display = 'flex';
      document.getElementById('mouldModalTitle').textContent = mode === 'add' ? 'Add New Mould' : 'Edit Mould';

      const f = document.getElementById('mouldForm');
      f.reset();

      if (data) {
        mouldFields.forEach(k => {
          const el = document.getElementById('mould_' + k);
          if (el) el.value = data[k] !== undefined && data[k] !== null ? data[k] : '';
        });
        // ALLOW EDITING
        document.getElementById('mould_original_id').value = data.mould_number || '';
        document.getElementById('mould_mould_number').readOnly = false;
      } else {
        document.getElementById('mould_original_id').value = '';
        document.getElementById('mould_mould_number').readOnly = false;
      }
      const transferBtn = document.getElementById('mouldTransferFromEditBtn');
      if (transferBtn) transferBtn.style.display = mode === 'edit' && data ? 'inline-block' : 'none';
      _mtEditRow = mode === 'edit' ? data : null;
      loadMachineList();
      loadLabourJobMachineList();
    }

    /* ---------- Mould transfer to another factory ---------- */
    let _mtEditRow = null;
    let _mtMouldNumber = null;

    function openMouldTransferFromEdit() {
      if (!_mtEditRow) return;
      document.getElementById('mouldModal').style.display = 'none';
      openMouldTransferModal(_mtEditRow);
    }

    function openMouldTransferModal(row) {
      if (!ensureSingleFactoryScope('transfer moulds')) return;
      const scope = JPSMS.factories.getWriteScope();
      const factories = (window.allowedFactories && window.allowedFactories.length)
        ? window.allowedFactories
        : (JPSMS.factories.getAllowed() || []);
      const targets = factories.filter(f => String(f.id) !== String(scope.id));
      if (!targets.length) {
        JPSMS.toast('You have no other factory to transfer this mould to.', 'error');
        return;
      }
      _mtMouldNumber = row.mould_number;
      document.getElementById('mtMouldLabel').textContent =
        `${row.mould_number || ''}${row.mould_name ? ' — ' + row.mould_name : ''}`;
      document.getElementById('mtFromFactory').textContent = scope.name || `Factory ${scope.id}`;
      const sel = document.getElementById('mtTargetFactory');
      sel.innerHTML = '<option value="">Select factory…</option>';
      targets.forEach(f => {
        const opt = document.createElement('option');
        opt.value = f.id;
        opt.textContent = f.name || f.code || `Factory ${f.id}`;
        sel.appendChild(opt);
      });
      document.getElementById('mtReason').value = '';
      document.getElementById('mouldTransferModal').style.display = 'flex';
    }

    async function confirmMouldTransfer() {
      const sel = document.getElementById('mtTargetFactory');
      const targetId = sel.value;
      const reason = document.getElementById('mtReason').value.trim();
      if (!targetId) return JPSMS.toast('Select the factory to transfer to.', 'error');
      if (!reason) return JPSMS.toast('Enter a reason for the transfer.', 'error');
      const targetName = sel.options[sel.selectedIndex].textContent;
      if (!confirm(`Transfer mould ${_mtMouldNumber} to ${targetName}? It will disappear from this factory.`)) return;

      const btn = document.getElementById('mtConfirmBtn');
      btn.disabled = true;
      try {
        const res = await JPSMS.api.post('/moulds/' + encodeURIComponent(_mtMouldNumber) + '/transfer', {
          target_factory_id: Number(targetId),
          reason
        });
        document.getElementById('mouldTransferModal').style.display = 'none';
        JPSMS.toast(res.message || 'Mould transferred', 'success');
        loadMasterData();
      } catch (e) {
        alert('Transfer failed: ' + e.message);
      } finally {
        btn.disabled = false;
      }
    }

    // Auto-calc PCS/HOUR and Target PCS/DAY from Cycle Time and No. of Cavities.
    // PCS/HOUR = (3600 / cycle_time) * cavity   (rounded down)
    // Target PCS/DAY = PCS/HOUR * 23 running hours
    function recalcMouldOutput() {
      const cycle = parseFloat(document.getElementById('mould_cycle_time').value);
      const cavRaw = parseFloat(document.getElementById('mould_no_of_cav').value);
      const cav = (isNaN(cavRaw) || cavRaw <= 0) ? 1 : cavRaw;
      const pcsEl = document.getElementById('mould_pcs_per_hour');
      const targetEl = document.getElementById('mould_target_pcs_day');
      if (isNaN(cycle) || cycle <= 0) {
        pcsEl.value = '';
        targetEl.value = '';
        return;
      }
      const pcsPerHour = Math.floor((3600 / cycle) * cav);
      pcsEl.value = pcsPerHour;
      targetEl.value = pcsPerHour * 23;
    }

    async function loadLabourJobMachineList() {
      const list = document.getElementById('labourJobMachineList');
      if (!list || list.children.length > 0) return;
      try {
        const res = await JPSMS.api.get('/labour-parties');
        if (res.ok) {
          const parties = res.data || [];
          const seen = new Set();
          const opts = [];
          parties.forEach(p => (p.machines || []).forEach(m => {
            if (m.machine && !seen.has(m.machine)) { seen.add(m.machine); opts.push(m.machine); }
          }));
          list.innerHTML = opts.map(m => `<option value="${m}">`).join('');
        }
      } catch (e) {
        console.error('loadLabourJobMachineList', e);
      }
    }

    async function loadMachineList() {
      if (document.getElementById('machineList').children.length > 0) return;
      try {
        const res = await JPSMS.api.get('/masters/machines?process=Moulding');
        if (res.ok) {
          const list = document.getElementById('machineList');
          const sorted = (res.data || []).slice().sort((a, b) => {
            const la = String(a.line || '').trim(), lb = String(b.line || '').trim();
            const ba = la.charAt(0) || 'Z', bb = lb.charAt(0) || 'Z';
            if (ba !== bb) return ba.localeCompare(bb);
            const lna = parseInt((la.match(/L(\d+)/i) || [0,0])[1], 10) || 999;
            const lnb = parseInt((lb.match(/L(\d+)/i) || [0,0])[1], 10) || 999;
            if (lna !== lnb) return lna - lnb;
            const na = parseInt((a.machine.match(/(\d+)$/) || [0,0])[1], 10) || 999;
            const nb = parseInt((b.machine.match(/(\d+)$/) || [0,0])[1], 10) || 999;
            return na - nb;
          });
          list.innerHTML = sorted.map(m => {
            const line = String(m.line || '').trim();
            // If machine already has ">" (line prefix stored in machine column), or if it starts with the line name, use as-is
            const startsWithLine = line && m.machine.replace(/\s+/g, '').toLowerCase().startsWith(line.replace(/\s+/g, '').toLowerCase());
            const display = (m.machine.includes('>') || startsWithLine) ? m.machine : (line ? `${line}>${m.machine}` : m.machine);
            return `<option value="${display}">`;
          }).join('');
        }
      } catch (e) {
        console.error(e);
      }
    }

    // Multi-select Picker Logic
    document.addEventListener('DOMContentLoaded', () => {
      const picker = document.getElementById('mould_sec_picker');
      if (picker) {
        picker.addEventListener('change', function () {
          const val = this.value;
          if (!val) return;

          // Optional: Check if valid machine (client-side)
          // const opts = Array.from(document.getElementById('machineList').options).map(o => o.value);
          // if (!opts.includes(val)) return; 

          const main = document.getElementById('mould_secondary_machine');
          if (main.value) {
            // Check duplicate
            const parts = main.value.split(',').map(s => s.trim());
            if (!parts.includes(val)) {
              main.value += ', ' + val;
            }
          } else {
            main.value = val;
          }
          this.value = ''; // Reset picker
        });
      }
    });

    async function saveMould() {
      if (!ensureSingleFactoryScope('save mould changes')) return;
      const payload = {};
      mouldFields.forEach(k => {
        const el = document.getElementById('mould_' + k);
        if (el) payload[k] = el.value;
      });

      // Audit User
      payload._user = JPSMS.auth.getUser().username || 'Unknown';

      try {
        let res;
        if (mouldMode === 'add') {
          res = await JPSMS.api.post('/moulds', payload);
        } else {
          const originalId = document.getElementById('mould_original_id').value;
          res = await JPSMS.api.put('/moulds/' + encodeURIComponent(originalId), payload);
        }
        alert(res.message);
        document.getElementById('mouldModal').style.display = 'none';
        loadMasterData();
      } catch (e) {
        alert('Error: ' + e.message);
      }
    }

    /* ============================================================
       MOULD VERIFICATION (strict 6-step badge workflow)
       PPC -> Quality -> Moulding -> Tool Room -> GM Approve -> NKB Authorise.
       Server enforces order + role; the UI mirrors it so only the eligible
       next step is actionable for the current user.
    ============================================================ */
    const MOULD_VERIFY_STEPS = [
      { key: 'ppc',      col: 'ppc',      label: 'PPC Check',              roles: ['sr_ppc_manager', 'sr__ppc_manager', 'ppc_manager', 'ppc_ass_manager'] },
      { key: 'quality',  col: 'quality',  label: 'Quality Check',          roles: ['quality', 'quality_ass__manager'] },
      { key: 'moulding', col: 'moulding', label: 'Moulding Check',         roles: ['moulding_manager', 'moulding_ass_manager'] },
      { key: 'toolroom', col: 'toolroom', label: 'Tool Room Check',        roles: ['toolroom_manager'] },
      { key: 'gm',       col: 'gm',       label: 'General Manager Approve', roles: ['general_manager'] },
      { key: 'nkb',      col: 'nkb',      label: 'NKB Authorise',          roles: [] } // superadmin only
    ];

    // How many of the ordered steps are stamped, and whether fully verified.
    function mouldVerifyProgress(row) {
      let done = 0;
      for (const s of MOULD_VERIFY_STEPS) {
        if (row['verify_' + s.col + '_at']) done++; else break;
      }
      return { done, total: MOULD_VERIFY_STEPS.length, verified: !!row.verify_nkb_at };
    }

    function currentUserCanVerifyStep(step) {
      // Special right "masters.verify_<step>" (User Management); the role rules below are the fallback.
      return JPSMS.auth.hasRight('masters.verify_' + step.key, () => currentUserCanVerifyStepByRole(step));
    }

    function currentUserCanVerifyStepByRole(step) {
      const u = JPSMS.auth.getUser() || {};
      const role = String(u.role_code || '').toLowerCase();
      // admin AND superadmin can complete any step, including NKB Authorise.
      if (role === 'superadmin' || role === 'admin') return true;
      return step.roles.includes(role);
    }

    let _mvCurrentMouldNumber = null;
    let _mvCurrentFactoryId = null;

    function openMouldVerifyModal(row) {
      _mvCurrentMouldNumber = row.mould_number;
      _mvCurrentFactoryId = row.factory_id != null ? row.factory_id : null;
      document.getElementById('mvMouldTitle').textContent =
        `${row.mould_number || ''}${row.mould_name ? ' — ' + row.mould_name : ''}`;
      renderMouldVerifySteps(row);
      const u = JPSMS.auth.getUser() || {};
      const urole = String(u.role_code || '').toLowerCase();
      const canReset = urole === 'superadmin' || urole === 'admin';
      const resetBtn = document.getElementById('mvResetBtn');
      const anyDone = MOULD_VERIFY_STEPS.some(s => row['verify_' + s.col + '_at']);
      resetBtn.style.display = (canReset && anyDone) ? 'inline-block' : 'none';
      document.getElementById('mouldVerifyModal').style.display = 'flex';
      loadMouldVerifyRemarksInline();
    }

    // Remarks are shared across every department: whichever department opens this
    // mould's verification sees all remarks any department has left. Any verification
    // department may also add one from here (not only whoever's step is pending).
    async function loadMouldVerifyRemarksInline() {
      // Bind this load to the mould that is open now, so a slow response for mould A
      // never renders into the panel after the user has switched to mould B.
      const mouldNumber = _mvCurrentMouldNumber;
      const wrap = document.getElementById('mvRemarks');
      const addBox = document.getElementById('mvRemarkAdd');
      if (wrap) wrap.innerHTML = '<span style="color:#94a3b8; font-size:0.78rem">Loading remarks…</span>';
      // Any logged-in user (every department) can add a remark everyone sees.
      if (addBox) addBox.style.display = (JPSMS.auth.getUser() || {}).username ? 'block' : 'none';
      try {
        const d = await JPSMS.api.get('/moulds/' + encodeURIComponent(mouldNumber) + '/verify-detail');
        if (mouldNumber !== _mvCurrentMouldNumber) return;
        if (d.ok && wrap) renderVerifyNotesInto(wrap, d.data.notes || []);
        else if (wrap) wrap.innerHTML = '<span style="color:#94a3b8; font-size:0.78rem">No remarks yet.</span>';
      } catch (_) {
        if (mouldNumber !== _mvCurrentMouldNumber) return;
        if (wrap) wrap.innerHTML = '<span style="color:#94a3b8; font-size:0.78rem">Could not load remarks.</span>';
      }
    }

    async function addMouldVerifyRemarkInline() {
      if (!_mvCurrentMouldNumber) return;
      const mouldNumber = _mvCurrentMouldNumber;
      const input = document.getElementById('mvRemarkInput');
      const note = (input && input.value || '').trim();
      if (!note) { alert('Please type a remark to add.'); return; }
      const dept = mouldVerifyDeptForUser();
      try {
        const res = await JPSMS.api.post(
          '/moulds/' + encodeURIComponent(mouldNumber) + '/verify-note',
          { step: dept && dept !== 'ALL' ? dept : 'nkb', note, session: JPSMS.auth.getUser() }
        );
        if (!res.ok) throw new Error(res.error);
        if (mouldNumber !== _mvCurrentMouldNumber) return;
        if (input) input.value = '';
        loadMouldVerifyRemarksInline();
        if (typeof loadMouldVerifyStatus === 'function') loadMouldVerifyStatus();
      } catch (e) {
        if (mouldNumber !== _mvCurrentMouldNumber) return;
        alert('Error: ' + e.message);
      }
    }

    function renderMouldVerifySteps(row) {
      const prog = mouldVerifyProgress(row);
      const banner = document.getElementById('mvBadgeBanner');
      banner.style.display = prog.verified ? 'flex' : 'none';

      // Verification is allowed on LOCAL too (the server forwards the action to
      // MAIN), so this is NOT gated by jmsMouldWriteAllowed() — unlike mould master
      // edits. Role + strict order are still enforced client- and server-side.
      const writeAllowed = true;
      const html = MOULD_VERIFY_STEPS.map((s, i) => {
        const at = row['verify_' + s.col + '_at'];
        const by = row['verify_' + s.col + '_by'];
        const isDone = !!at;
        const isNext = !isDone && i === prog.done;
        const canAct = isNext && writeAllowed && currentUserCanVerifyStep(s);

        let right = '';
        if (isDone) {
          right = `<span style="color:#166534; font-size:0.72rem; text-align:right">
                     <i class="bi bi-check-circle-fill"></i> ${by || ''}<br>
                     <span style="color:#94a3b8">${new Date(at).toLocaleString()}</span>
                   </span>`;
        } else if (canAct) {
          right = `<button onclick="openMouldVerifyDetail('${s.key}')" class="btn-action"
                     style="padding:5px 14px; font-size:0.76rem; background:#2563eb">Approve</button>`;
        } else if (isNext) {
          right = `<span style="color:#94a3b8; font-size:0.72rem">Awaiting ${s.label}</span>`;
        } else {
          right = `<span style="color:#cbd5e1; font-size:0.72rem"><i class="bi bi-lock-fill"></i> Locked</span>`;
        }

        const circleBg = isDone ? '#16a34a' : (isNext ? '#2563eb' : '#e2e8f0');
        const circleColor = (isDone || isNext) ? '#fff' : '#94a3b8';
        return `
          <div style="display:flex; align-items:center; gap:12px; padding:10px 12px; border:1px solid ${isNext ? '#bfdbfe' : '#e2e8f0'}; border-radius:8px; background:${isDone ? '#f0fdf4' : (isNext ? '#eff6ff' : '#f8fafc')}">
            <div style="width:26px; height:26px; border-radius:50%; background:${circleBg}; color:${circleColor}; display:flex; align-items:center; justify-content:center; font-weight:700; font-size:0.8rem; flex:0 0 auto">${isDone ? '<i class=\"bi bi-check-lg\"></i>' : (i + 1)}</div>
            <div style="flex:1"><div style="font-weight:600; font-size:0.86rem; color:#0f172a">${s.label}</div></div>
            <div>${right}</div>
          </div>`;
      }).join('');
      document.getElementById('mvSteps').innerHTML = html;
    }

    async function submitMouldVerifyStep(stepKey) {
      if (!_mvCurrentMouldNumber) return;
      const step = MOULD_VERIFY_STEPS.find(s => s.key === stepKey);
      if (!step) return;
      if (!confirm(`Confirm "${step.label}" for mould ${_mvCurrentMouldNumber}?`)) return;
      try {
        const res = await JPSMS.api.post(
          '/moulds/' + encodeURIComponent(_mvCurrentMouldNumber) + '/verify',
          { step: stepKey, session: JPSMS.auth.getUser() }
        );
        alert(res.message || 'Done');
        document.getElementById('mouldVerifyModal').style.display = 'none';
        loadMasterData();
      } catch (e) {
        alert('Error: ' + e.message);
      }
    }

    async function resetMouldVerify() {
      if (!_mvCurrentMouldNumber) return;
      if (!confirm(`Reset the ENTIRE verification chain for mould ${_mvCurrentMouldNumber}? All 6 steps must be redone.`)) return;
      try {
        const res = await JPSMS.api.post(
          '/moulds/' + encodeURIComponent(_mvCurrentMouldNumber) + '/verify/reset',
          { session: JPSMS.auth.getUser() }
        );
        alert(res.message || 'Reset');
        document.getElementById('mouldVerifyModal').style.display = 'none';
        loadMasterData();
        if (typeof loadMouldVerifyStatus === 'function') loadMouldVerifyStatus();
      } catch (e) {
        alert('Error: ' + e.message);
      }
    }

    /* ---- Verification Detail modal (read-only master + history + notes + confirm) ---- */
    let _mvdStepKey = null;

    function mvEsc(v) {
      return String(v == null ? '' : v).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    }

    async function openMouldVerifyDetail(stepKey) {
      if (!_mvCurrentMouldNumber) return;
      // stepKey null = view-only (from "View Mould Details"): same read-only master,
      // recent jobs and remarks, but no approval and no step-bound note box.
      _mvdStepKey = stepKey || null;
      const step = stepKey ? MOULD_VERIFY_STEPS.find(s => s.key === stepKey) : null;
      const viewOnly = !step;
      document.getElementById('mvdTitle').textContent = viewOnly ? 'Mould Details' : 'Verification — ' + step.label;
      const confirmBtn = document.getElementById('mvdConfirmBtn');
      if (confirmBtn) confirmBtn.style.display = viewOnly ? 'none' : '';
      // Quality Check uses a fixed form (average readings + remark) instead of the
      // free-text box; other steps keep the free-text box.
      const isQuality = !viewOnly && stepKey === 'quality';
      const noteWrap = document.getElementById('mvdNoteAddWrap');
      if (noteWrap) noteWrap.style.display = (viewOnly || isQuality) ? 'none' : 'flex';
      const qForm = document.getElementById('mvdQualityForm');
      if (qForm) qForm.style.display = isQuality ? 'block' : 'none';
      ['mvqPcsWt', 'mvqRunnerWt', 'mvqCycle', 'mvqRemarks'].forEach(k => {
        const el = document.getElementById(k);
        if (el) el.value = '';
      });
      document.getElementById('mvdMouldTitle').textContent = '';
      document.getElementById('mvdMasterGrid').innerHTML = '';
      document.getElementById('mvdNotes').innerHTML = '';
      document.getElementById('mvdNoteInput').value = '';
      document.getElementById('mvdHistory').innerHTML = 'Loading…';
      document.getElementById('mvdConfirmLabel').textContent = 'Confirm ' + (step ? step.label : 'Approval');
      document.getElementById('mouldVerifyDetailModal').style.display = 'flex';

      try {
        // Pass the factory of the row that was clicked, so a same-numbered mould
        // from another factory (often with empty machines) is not shown instead.
        const fq = _mvCurrentFactoryId != null && _mvCurrentFactoryId !== '' ? '?factory_id=' + encodeURIComponent(_mvCurrentFactoryId) : '';
        const res = await JPSMS.api.get('/moulds/' + encodeURIComponent(_mvCurrentMouldNumber) + '/verify-detail' + fq);
        if (!res.ok) throw new Error(res.error);
        renderVerifyDetail(res.data);
      } catch (e) {
        document.getElementById('mvdMasterGrid').innerHTML = `<span style="color:#dc2626">Failed to load: ${mvEsc(e.message)}</span>`;
      }
      // Last 2 jobs load independently so a DPR hiccup doesn't block approval.
      try {
        const h = await JPSMS.api.get('/moulds/' + encodeURIComponent(_mvCurrentMouldNumber) + '/recent-jobs?limit=2');
        if (h.ok) renderRecentJobs(h.data);
        else document.getElementById('mvdHistory').innerHTML = '<span style="color:#94a3b8">No recent jobs available.</span>';
      } catch (_) {
        document.getElementById('mvdHistory').innerHTML = '<span style="color:#94a3b8">No recent jobs available.</span>';
      }
    }

    function renderVerifyDetail(data) {
      const m = data.mould || {};
      document.getElementById('mvdMouldTitle').textContent =
        `${m.mould_number || ''}${m.mould_name ? ' — ' + m.mould_name : ''}`;
      // Read-only master fields (plain text, no inputs => cannot be edited here).
      document.getElementById('mvdMasterGrid').innerHTML = mouldFields.map(k => {
        const label = mouldColumnTitles[k] || k.replace(/_/g, ' ').toUpperCase();
        const val = m[k];
        return `<div style="padding:5px 0; border-bottom:1px solid #f1f5f9">
                  <div style="font-size:0.64rem; color:#94a3b8; letter-spacing:0.02em">${label}</div>
                  <div style="color:#0f172a; font-weight:600">${val == null || val === '' ? '—' : mvEsc(val)}</div>
                </div>`;
      }).join('');
      renderVerifyNotes(data.notes || []);
    }

    function renderVerifyNotes(notes) {
      renderVerifyNotesInto(document.getElementById('mvdNotes'), notes);
    }

    function renderVerifyNotesInto(wrap, notes) {
      if (!wrap) return;
      if (!notes.length) {
        wrap.innerHTML = '<span style="color:#94a3b8; font-size:0.76rem">No remarks added yet.</span>';
        return;
      }
      // Department name without the step verb: "Quality", "Moulding", "PPC", ...
      const stepLabel = k => k === 'general' ? 'General'
        : ((MOULD_VERIFY_STEPS.find(s => s.key === k) || {}).label || k).replace(/ (Check|Approve|Authorise)$/, '');
      const urole = String((JPSMS.auth.getUser() || {}).role_code || '').toLowerCase();
      const canDelete = urole === 'admin' || urole === 'superadmin';
      wrap.innerHTML = notes.map(n => `
        <div style="border:1px solid #e2e8f0; border-radius:6px; padding:7px 10px; background:#f8fafc; display:flex; gap:8px; align-items:flex-start">
          <div style="flex:1; min-width:0">
            <div style="font-size:0.82rem; color:#0f172a; white-space:pre-wrap">${mvEsc(n.note)}</div>
            <div style="font-size:0.66rem; color:#94a3b8; margin-top:3px"><span style="background:#dbeafe; color:#1e40af; font-weight:700; padding:1px 6px; border-radius:4px">${mvEsc(stepLabel(n.step))}</span> · ${mvEsc(n.created_by || '')} · ${new Date(n.created_at).toLocaleString()}</div>
          </div>
          ${canDelete && n.sync_id ? `<button type="button" onclick="deleteMouldVerifyRemark('${mvEsc(n.sync_id)}')" title="Delete this remark (Admin)" style="border:none; background:none; color:#dc2626; cursor:pointer; padding:2px 4px; flex:0 0 auto"><i class="bi bi-trash"></i></button>` : ''}
        </div>`).join('');
    }

    // Admin/Superadmin: delete one remark (removed on every server via sync).
    async function deleteMouldVerifyRemark(syncId) {
      const mouldNumber = _mvCurrentMouldNumber;
      if (!mouldNumber || !syncId) return;
      if (!confirm(`Delete this remark from mould ${mouldNumber}? It will be removed for every department.`)) return;
      try {
        const res = await JPSMS.api.post(
          '/moulds/' + encodeURIComponent(mouldNumber) + '/verify-note/delete',
          { sync_id: syncId, session: JPSMS.auth.getUser() }
        );
        if (!res.ok) throw new Error(res.error);
      } catch (e) {
        alert('Error: ' + e.message);
        return;
      }
      loadMouldVerifyRemarksInline();
      const detail = document.getElementById('mouldVerifyDetailModal');
      if (detail && detail.style.display === 'flex') {
        try {
          const d = await JPSMS.api.get('/moulds/' + encodeURIComponent(mouldNumber) + '/verify-detail');
          if (d.ok) renderVerifyNotes(d.data.notes || []);
        } catch (_) { /* inline list already refreshed */ }
      }
      if (typeof loadMouldVerifyStatus === 'function') loadMouldVerifyStatus();
    }

    // Last 2 jobs — each a clickable card showing the REAL average cycle time and
    // weight from the actual run, expanding to per-day / downtime / QC detail.
    let _mvdJobs = [];

    function mvNum(v, dp) {
      if (v == null || v === '' || isNaN(Number(v))) return '—';
      return Number(v).toLocaleString('en-IN', dp != null ? { minimumFractionDigits: dp, maximumFractionDigits: dp } : {});
    }
    function mvDate(s) { return s ? new Date(s).toLocaleDateString() : '—'; }

    function renderRecentJobs(data) {
      _mvdJobs = (data && data.jobs) || [];
      const host = document.getElementById('mvdHistory');
      if (!_mvdJobs.length) {
        host.innerHTML = '<span style="color:#94a3b8; font-size:0.78rem">No jobs recorded for this mould yet.</span>';
        return;
      }
      host.innerHTML = _mvdJobs.map((j, i) => {
        const label = j.jobCardNo || j.planId || j.jobKey || 'Job';
        const meta = [j.machine, j.colour].filter(Boolean).join(' · ');
        const dates = `${mvDate(j.startDate)}${j.endDate && j.endDate !== j.startDate ? ' – ' + mvDate(j.endDate) : ''}`;
        const sub = [dates, j.orderNo].filter(Boolean).join(' · ');
        return `
          <div onclick="toggleMvdJob(${i})" onkeydown="mvdJobKey(event, ${i})" role="button" tabindex="0" aria-expanded="${i === 0 ? 'true' : 'false'}" aria-controls="mvdJobDetail${i}" style="border:1px solid ${i === 0 ? '#bfdbfe' : '#e2e8f0'}; border-radius:10px; padding:10px 12px; margin-bottom:8px; cursor:pointer; background:${i === 0 ? '#f8fbff' : '#fff'}">
            <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:8px">
              <div>
                <span style="font-weight:700; color:#0f172a">${mvEsc(label)}</span>
                ${meta ? `<span style="font-size:0.72rem; color:#64748b"> · ${mvEsc(meta)}</span>` : ''}
                <div style="font-size:0.72rem; color:#64748b">${mvEsc(sub)}</div>
              </div>
              <span style="font-size:0.68rem; color:#94a3b8"><i class="bi bi-chevron-down" id="mvdJobChev${i}"></i></span>
            </div>
            <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(84px, 1fr)); gap:6px; margin-top:8px">
              ${mvTile('GOOD', mvNum(j.good), '#0f172a', '#f8fafc')}
              ${mvTile('REJECT', mvNum(j.reject) + (j.rejectPct ? ` <span style="font-size:0.62rem;color:#64748b">${j.rejectPct}%</span>` : ''), '#0f172a', '#f8fafc')}
              ${mvTile('AVG CYCLE <span style="font-size:0.58rem">REAL</span>', j.avgCycleReal != null ? mvNum(j.avgCycleReal, 1) + ' s' : '—', '#1d4ed8', '#eff6ff')}
              ${mvTile('AVG WEIGHT <span style="font-size:0.58rem">REAL</span>', j.avgWeightReal != null ? mvNum(j.avgWeightReal, 3) : '—', '#1d4ed8', '#eff6ff')}
            </div>
            <div id="mvdJobDetail${i}" style="display:${i === 0 ? 'block' : 'none'}; margin-top:10px; border-top:1px solid #eef2f7; padding-top:10px">
              ${renderJobDetail(j)}
            </div>
          </div>`;
      }).join('');
    }

    function mvTile(label, val, color, bg) {
      return `<div style="background:${bg}; border-radius:6px; padding:6px 8px">
                <div style="font-size:0.62rem; color:#94a3b8; letter-spacing:0.02em">${label}</div>
                <div style="font-size:0.95rem; font-weight:700; color:${color}">${val}</div>
              </div>`;
    }

    function renderJobDetail(j) {
      const rows = [
        ['Cycle — std vs real', `${j.stdCycle != null ? mvNum(j.stdCycle, 1) + ' s' : '—'} → <b>${j.avgCycleReal != null ? mvNum(j.avgCycleReal, 1) + ' s' : '—'}</b>`],
        ['Weight — std vs real', `${j.stdWeightKg != null ? mvNum(j.stdWeightKg, 3) + ' kg' : '—'} → <b>${j.avgWeightReal != null ? mvNum(j.avgWeightReal, 3) : '—'}</b>`],
        ['Shots', mvNum(j.shots)],
        ['Downtime', mvNum(j.downtime) + ' min'],
        ['QC sample weight (avg)', j.qcWeightAvg != null ? mvNum(j.qcWeightAvg, 3) : '—'],
        ['Operator', (j.operators && j.operators.length) ? mvEsc(j.operators.join(', ')) : '—']
      ].map(([k, v]) => `<div style="display:flex; justify-content:space-between; gap:10px">
                           <span style="color:#64748b">${k}</span><span style="color:#0f172a; text-align:right">${v}</span>
                         </div>`).join('');
      const perDay = (j.perDay || []).map(r =>
        `${mvDate(r.d)}: ${mvNum(r.good)}g/${mvNum(r.reject)}r`).join(' · ');
      const dtr = (j.downtimeReasons || []).slice(0, 4)
        .map(d => `${mvEsc(d.reason)} ${mvNum(d.minutes)}m`).join(', ');
      return `
        <div style="display:grid; grid-template-columns:1fr 1fr; gap:5px 16px; font-size:0.78rem">${rows}</div>
        ${perDay ? `<div style="font-size:0.68rem; color:#94a3b8; margin-top:8px">Per day — ${perDay}</div>` : ''}
        ${dtr ? `<div style="font-size:0.68rem; color:#94a3b8; margin-top:3px">Top downtime — ${dtr}</div>` : ''}`;
    }

    function toggleMvdJob(i) {
      const d = document.getElementById('mvdJobDetail' + i);
      const chev = document.getElementById('mvdJobChev' + i);
      if (!d) return;
      const show = d.style.display === 'none';
      d.style.display = show ? 'block' : 'none';
      if (chev) chev.className = show ? 'bi bi-chevron-up' : 'bi bi-chevron-down';
      const card = d.closest('[role="button"]');
      if (card) card.setAttribute('aria-expanded', show ? 'true' : 'false');
    }

    // Enter / Space toggle for the keyboard-focusable job cards.
    function mvdJobKey(ev, i) {
      if (ev.key === 'Enter' || ev.key === ' ' || ev.key === 'Spacebar') {
        ev.preventDefault();
        toggleMvdJob(i);
      }
    }

    async function addMouldVerifyNote() {
      if (!_mvCurrentMouldNumber || !_mvdStepKey) return;
      const note = document.getElementById('mvdNoteInput').value.trim();
      if (!note) { alert('Please type a detail to add.'); return; }
      try {
        const res = await JPSMS.api.post(
          '/moulds/' + encodeURIComponent(_mvCurrentMouldNumber) + '/verify-note',
          { step: _mvdStepKey, note, session: JPSMS.auth.getUser() }
        );
        if (!res.ok) throw new Error(res.error);
        document.getElementById('mvdNoteInput').value = '';
        // Reload just the notes.
        const d = await JPSMS.api.get('/moulds/' + encodeURIComponent(_mvCurrentMouldNumber) + '/verify-detail');
        if (d.ok) renderVerifyNotes(d.data.notes || []);
        if (typeof loadMouldVerifyStatus === 'function') loadMouldVerifyStatus();
      } catch (e) {
        alert('Error: ' + e.message);
      }
    }

    async function confirmMouldVerifyFromDetail() {
      if (!_mvCurrentMouldNumber || !_mvdStepKey) return;
      const step = MOULD_VERIFY_STEPS.find(s => s.key === _mvdStepKey);
      // Quality Check: the three average readings are required and are saved,
      // with the remark, as one formatted remark before the step is stamped.
      let qualityNote = null;
      if (_mvdStepKey === 'quality') {
        const val = id => (document.getElementById(id) || {}).value;
        const num = id => { const v = String(val(id) || '').trim(); return v !== '' && Number.isFinite(Number(v)) && Number(v) >= 0 ? v : null; };
        const pcs = num('mvqPcsWt'), runner = num('mvqRunnerWt'), cycle = num('mvqCycle');
        const missing = [[pcs, 'Pcs weight'], [runner, 'Runner weight'], [cycle, 'Cycle time']].filter(x => x[0] === null).map(x => x[1]);
        if (missing.length) { alert('Please fill: ' + missing.join(', ') + '.'); return; }
        const rmk = String(val('mvqRemarks') || '').trim();
        qualityNote = `Average Details\nPcs weight in gms : ${pcs}\nRunner weight in gms : ${runner}\nCycle time in Sec. : ${cycle}\n\nRemarks:- ${rmk || '—'}`;
      }
      if (!confirm(`Confirm "${step ? step.label : 'this step'}" for mould ${_mvCurrentMouldNumber}? This cannot be undone (only Admin/Superadmin can reset).`)) return;
      // A remark typed in the box but not yet added is saved first — before this,
      // Confirm silently dropped it, so department remarks were lost.
      const pendingInput = document.getElementById('mvdNoteInput');
      const pendingNote = qualityNote || (pendingInput && pendingInput.value || '').trim();
      if (pendingNote) {
        try {
          const nr = await JPSMS.api.post(
            '/moulds/' + encodeURIComponent(_mvCurrentMouldNumber) + '/verify-note',
            { step: _mvdStepKey, note: pendingNote, session: JPSMS.auth.getUser() }
          );
          if (!nr.ok) throw new Error(nr.error);
          pendingInput.value = '';
        } catch (e) {
          alert('Your remark could not be saved, so the approval was not done: ' + e.message);
          return;
        }
      }
      try {
        const res = await JPSMS.api.post(
          '/moulds/' + encodeURIComponent(_mvCurrentMouldNumber) + '/verify',
          { step: _mvdStepKey, session: JPSMS.auth.getUser() }
        );
        alert(res.message || 'Done');
        document.getElementById('mouldVerifyDetailModal').style.display = 'none';
        document.getElementById('mouldVerifyModal').style.display = 'none';
        loadMasterData();
        if (typeof loadMouldVerifyStatus === 'function') loadMouldVerifyStatus();
      } catch (e) {
        alert('Error: ' + e.message);
      }
    }

    /* ============================================================
       VERIFICATION STATUS panel + per-department pending badge (Mould Master).
       Read-only, visible to everyone; drives quick access + Excel download.
    ============================================================ */
    let _mvStatusData = null;
    let _mvPendingFilter = null; // Set<mould_number> or null

    // Which step (department) is the current user responsible for? admin/superadmin => 'ALL'.
    function mouldVerifyDeptForUser() {
      const u = JPSMS.auth.getUser() || {};
      const role = String(u.role_code || '').toLowerCase();
      if (role === 'admin' || role === 'superadmin') return 'ALL';
      const step = MOULD_VERIFY_STEPS.find(s => s.roles.includes(role));
      if (step) return step.key;
      if (role === 'general_manager') return 'gm';
      return null;
    }

    // Register the DataTables row filter once — filters #masterTable to the moulds
    // in _mvPendingFilter (by mould_number) when a pending chip is active.
    function ensureMouldVerifyFilter() {
      if (window._mvFilterRegistered || !window.$ || !$.fn || !$.fn.dataTable) return;
      $.fn.dataTable.ext.search.push(function (settings, searchData, dataIndex) {
        if (!settings.nTable || settings.nTable.id !== 'masterTable') return true;
        if (!_mvPendingFilter) return true;
        const rowObj = settings.aoData[dataIndex] && settings.aoData[dataIndex]._aData;
        return rowObj ? _mvPendingFilter.has(String(rowObj.mould_number)) : true;
      });
      window._mvFilterRegistered = true;
    }

    async function loadMouldVerifyStatus() {
      const panel = document.getElementById('mouldVerifyStatusPanel');
      if (!panel) return;
      ensureMouldVerifyFilter();
      panel.style.display = 'block';
      if (!_mvStatusData) panel.innerHTML = '<span style="color:#94a3b8; font-size:0.8rem">Loading verification status…</span>';
      try {
        const res = await JPSMS.api.get('/moulds/verification-summary');
        if (!res.ok) throw new Error(res.error);
        _mvStatusData = res.data;
        renderMouldVerifyStatusPanel(res.data);
        // Remark badges in the mould table come from this same summary; redraw the
        // rows so each mould with remarks shows its badge without opening it.
        window._mvRemarkSummary = res.data.remarks || {};
        try {
          if (window.$ && $.fn.dataTable && $.fn.dataTable.isDataTable('#masterTable')) {
            $('#masterTable').DataTable().rows().invalidate('data').draw(false);
          }
        } catch (_) { /* table not ready yet; next render picks the badges up */ }
      } catch (e) {
        panel.innerHTML = '<span style="color:#dc2626; font-size:0.8rem">Could not load verification status.</span>';
      }
    }

    function hideMouldVerifyStatus() {
      const panel = document.getElementById('mouldVerifyStatusPanel');
      if (panel) panel.style.display = 'none';
      if (_mvPendingFilter) clearMouldPendingFilter();
    }

    // The summary endpoint is company-wide, but the mould table is narrowed to the
    // active factory scope (masters-script-2.js). Apply the same scope here so the
    // counts match the rows the table actually shows.
    function mouldVerifyScopeFactoryId() {
      if (typeof currentFactoryScope === 'undefined') return null;
      if (currentFactoryScope && currentFactoryScope.isAll) return null;
      return (currentFactoryScope && currentFactoryScope.id)
        || (typeof currentWriteScope !== 'undefined' && currentWriteScope && currentWriteScope.id)
        || null;
    }

    function scopedMouldVerifyData(data) {
      const fid = mouldVerifyScopeFactoryId();
      const all = data.moulds || [];
      const moulds = fid ? all.filter(m => String(m.factory_id) === String(fid)) : all;
      const pendingByStep = {}; MOULD_VERIFY_STEPS.forEach(s => { pendingByStep[s.key] = 0; });
      let verified = 0, inProgress = 0, notStarted = 0;
      moulds.forEach(m => {
        if (m.verified) { verified++; return; }
        if (m.nextStep) pendingByStep[m.nextStep] = (pendingByStep[m.nextStep] || 0) + 1;
        if (m.done > 0) inProgress++; else notStarted++;
      });
      return { totals: { total: moulds.length, verified, inProgress, notStarted }, pendingByStep, moulds };
    }

    function renderMouldVerifyStatusPanel(rawData) {
      const panel = document.getElementById('mouldVerifyStatusPanel');
      if (!panel) return;
      const data = scopedMouldVerifyData(rawData);
      const t = data.totals || {};
      const dept = mouldVerifyDeptForUser();

      // "Pending your verification" badge.
      let myBadge = '';
      if (dept && dept !== 'ALL') {
        const n = (data.pendingByStep && data.pendingByStep[dept]) || 0;
        const label = (MOULD_VERIFY_STEPS.find(s => s.key === dept) || {}).label || 'your step';
        myBadge = `<button onclick="setMouldPendingFilter('${dept}')" style="border:none; cursor:pointer; padding:6px 12px; border-radius:999px; font-weight:800; font-size:0.8rem; background:${n > 0 ? '#fef3c7' : '#dcfce7'}; color:${n > 0 ? '#92400e' : '#166534'}">
                     <i class="bi bi-hourglass-split"></i> Pending your verification (${label}): ${n}
                   </button>`;
      } else if (dept === 'ALL') {
        const totalPending = t.total - t.verified;
        myBadge = `<button onclick="setMouldPendingFilter('ALL')" style="border:none; cursor:pointer; padding:6px 12px; border-radius:999px; font-weight:800; font-size:0.8rem; background:#eef2ff; color:#3730a3">
                     <i class="bi bi-hourglass-split"></i> Pending verification: ${totalPending}
                   </button>`;
      }

      const totalsHtml = `
        <span style="font-size:0.82rem; color:#166534; font-weight:700"><i class="bi bi-patch-check-fill"></i> Verified: ${t.verified || 0}</span>
        <span style="font-size:0.82rem; color:#92400e; font-weight:700">In progress: ${t.inProgress || 0}</span>
        <span style="font-size:0.82rem; color:#64748b; font-weight:700">Not started: ${t.notStarted || 0}</span>
        <span style="font-size:0.82rem; color:#0f172a; font-weight:700">Total: ${t.total || 0}</span>`;

      // Per-department pending chips (click to filter).
      const chips = MOULD_VERIFY_STEPS.map(s => {
        const n = (data.pendingByStep && data.pendingByStep[s.key]) || 0;
        const active = n > 0;
        return `<button onclick="setMouldPendingFilter('${s.key}')" title="Show moulds pending ${s.label}"
                  style="border:1px solid ${active ? '#fcd34d' : '#e2e8f0'}; cursor:pointer; padding:3px 10px; border-radius:999px; font-size:0.72rem; font-weight:700; background:${active ? '#fffbeb' : '#f8fafc'}; color:${active ? '#92400e' : '#94a3b8'}">
                  ${s.label}: ${n}
                </button>`;
      }).join(' ');

      const filterActive = !!_mvPendingFilter;
      panel.innerHTML = `
        <div style="display:flex; flex-wrap:wrap; align-items:center; gap:10px 14px; justify-content:space-between">
          <div style="display:flex; flex-wrap:wrap; align-items:center; gap:10px">
            <span style="font-weight:800; color:#0f172a; font-size:0.9rem">Verification Status</span>
            ${totalsHtml}
          </div>
          <div style="display:flex; align-items:center; gap:8px">
            ${myBadge}
            <button onclick="downloadMouldVerifyExcel()" class="btn-action" style="padding:6px 12px; font-size:0.78rem; background:#0f766e"><i class="bi bi-file-earmark-excel"></i> Excel</button>
          </div>
        </div>
        <div style="margin-top:8px; display:flex; flex-wrap:wrap; align-items:center; gap:6px">
          <span style="font-size:0.7rem; color:#94a3b8; margin-right:2px">PENDING BY DEPT:</span>
          ${chips}
          ${filterActive ? `<button onclick="clearMouldPendingFilter()" style="border:none; cursor:pointer; padding:3px 10px; border-radius:999px; font-size:0.72rem; font-weight:700; background:#fee2e2; color:#b91c1c"><i class="bi bi-x-lg"></i> Clear filter</button>` : ''}
        </div>`;
    }

    function setMouldPendingFilter(stepKey) {
      if (!_mvStatusData) return;
      const set = new Set();
      scopedMouldVerifyData(_mvStatusData).moulds.forEach(m => {
        if (m.verified) return;
        if (stepKey === 'ALL' || m.nextStep === stepKey) set.add(String(m.mould_number));
      });
      _mvPendingFilter = set;
      ensureMouldVerifyFilter();
      if (typeof masterTable !== 'undefined' && masterTable) masterTable.draw();
      renderMouldVerifyStatusPanel(_mvStatusData);
    }

    function clearMouldPendingFilter() {
      _mvPendingFilter = null;
      if (typeof masterTable !== 'undefined' && masterTable) masterTable.draw();
      if (_mvStatusData) renderMouldVerifyStatusPanel(_mvStatusData);
    }

    async function downloadMouldVerifyExcel() {
      const headers = {};
      try {
        const token = localStorage.getItem('token');
        if (token) headers['Authorization'] = `Bearer ${token}`;
        const u = JSON.parse(localStorage.getItem('user') || '{}');
        if (u && u.username) headers['X-User-Name'] = u.username;
        const fid = localStorage.getItem('jpsms_factory_id');
        if (fid) headers['X-Factory-ID'] = fid;
      } catch (_) {}
      try {
        const res = await fetch('/api/moulds/verification-status.xlsx', { headers });
        if (!res.ok) throw new Error(`Download failed (${res.status})`);
        const blob = await res.blob();
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `Mould_Verification_Status_${new Date().toISOString().slice(0, 10)}.xlsx`;
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      } catch (e) {
        alert(e.message || 'Excel download failed');
      }
    }

    async function viewMouldHistory(id) {
      try {
        const res = await JPSMS.api.get('/moulds/history/' + encodeURIComponent(id));
        if (!res.ok) throw new Error(res.error);

        const tbody = document.getElementById('historyBody');
        tbody.innerHTML = res.data.map(r => {
          // Beautify Changes
          let chgHtml = '';
          try {
            const chg = typeof r.changed_fields === 'string' ? JSON.parse(r.changed_fields) : r.changed_fields;
            if (chg.message) {
              const safeMsg = String(chg.message).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
              chgHtml = `<span style="color:green">${safeMsg}</span>`;
            } else {
              chgHtml = Object.keys(chg).map(k => {
                const oldV = chg[k].old !== undefined ? chg[k].old : '(empty)';
                const newV = chg[k].new;
                // Beautify Key
                const label = k.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
                return `<div style="font-size:0.75rem"><b>${label}:</b> ${oldV} &rarr; <span style="color:blue;font-weight:bold">${newV}</span></div>`;
              }).join('');
            }
          } catch (e) { chgHtml = String(r.changed_fields); }

          return `
               <tr>
                 <td>${new Date(r.changed_at).toLocaleString()}</td>
                 <td>${r.changed_by}</td>
                 <td>${r.action_type}</td>
                 <td>${chgHtml}</td>
               </tr>
             `;
        }).join('');

        document.getElementById('historyModal').style.display = 'flex';
      } catch (e) { alert(e.message); }
    }

    async function viewMachineHistory(encodedMachineId) {
      try {
        const res = await JPSMS.api.get('/machines/history/' + encodedMachineId);
        if (!res.ok) throw new Error(res.error);

        const rows = Array.isArray(res.data) ? res.data : [];
        const tbody = document.getElementById('historyBody');

        if (!rows.length) {
          tbody.innerHTML = `<tr><td colspan="4" style="text-align:center; padding:20px; color:#64748b">No machine history found.</td></tr>`;
          document.getElementById('historyModal').style.display = 'flex';
          return;
        }

        tbody.innerHTML = rows.map(r => {
          let chgHtml = '';
          try {
            const chg = typeof r.changed_fields === 'string' ? JSON.parse(r.changed_fields) : (r.changed_fields || {});
            if (chg.message) {
              const safeMsg = String(chg.message).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
              chgHtml = `<span style="color:green">${safeMsg}</span>`;
            } else {
              chgHtml = Object.keys(chg).map(k => {
                const oldV = chg[k].old !== undefined ? chg[k].old : '(empty)';
                const newV = chg[k].new !== undefined ? chg[k].new : '(empty)';
                const label = k.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
                return `<div style="font-size:0.75rem"><b>${label}:</b> ${oldV} &rarr; <span style="color:blue;font-weight:bold">${newV}</span></div>`;
              }).join('');
            }
          } catch (e) {
            chgHtml = String(r.changed_fields || '');
          }

          return `
               <tr>
                 <td>${new Date(r.changed_at).toLocaleString()}</td>
                 <td>${r.changed_by || '-'}</td>
                 <td>${r.action_type}</td>
                 <td>${chgHtml}</td>
               </tr>
             `;
        }).join('');

        document.getElementById('historyModal').style.display = 'flex';
      } catch (e) { alert(e.message); }
    }

    function closeOrderCompletionHistoryModal() {
      const modal = document.getElementById('orderCompletionHistoryModal');
      if (modal) modal.style.display = 'none';
    }

    async function openOrderCompletionHistory(orderNo = '', factoryId = '') {
      if (!JPSMS.auth.isAdminLike()) {
        JPSMS.toast('Only Admin or Superadmin can view completion history.', 'error');
        return;
      }

      const modal = document.getElementById('orderCompletionHistoryModal');
      const body = document.getElementById('orderCompletionHistoryBody');
      const title = document.getElementById('orderCompletionHistoryTitle');
      const summary = document.getElementById('orderCompletionHistorySummary');

      try {
        if (body) {
          body.innerHTML = `<tr><td colspan="6" style="padding:24px; text-align:center; color:#64748b;">Loading completion history...</td></tr>`;
        }
        if (title) {
          title.textContent = orderNo ? `Completion history for ${orderNo}` : 'Recent completion confirmations';
        }
        if (summary) {
          summary.textContent = orderNo
            ? 'Date-wise status changes, confirmations, and restores for the selected order.'
            : 'Date-wise status changes across the allowed factory scope.';
        }
        modal.style.display = 'flex';

        const qs = new URLSearchParams();
        if (orderNo) qs.set('order_no', orderNo);
        if (factoryId) qs.set('factory_id', factoryId);

        const res = await JPSMS.api.get('/orders/completion-history' + (qs.toString() ? `?${qs.toString()}` : ''));
        if (!res.ok) throw new Error(res.error || 'Unable to load completion history');

        const rows = Array.isArray(res.data) ? res.data : [];
        if (!rows.length) {
          body.innerHTML = `<tr><td colspan="6" style="padding:24px; text-align:center; color:#64748b;">No completion history found yet.</td></tr>`;
          return;
        }

        body.innerHTML = rows.map(row => {
          const canRestore = String(row.action_type || '').toUpperCase() === 'CONFIRMED_COMPLETE'
            || String(row.master_status_after || '').toLowerCase() === 'completed';
          const details = [
            row.summary_text || '-',
            row.change_to ? `To: ${row.change_to}` : '',
            row.master_status_before || row.master_status_after
              ? `Master: ${row.master_status_before || '-'} -> ${row.master_status_after || '-'}`
              : ''
          ].filter(Boolean).join('<br>');
          return `
            <tr>
              <td>${row.changed_at ? moment(row.changed_at).format('DD-MMM-YYYY hh:mm A') : '-'}</td>
              <td>${row.factory_name || '-'}</td>
              <td>${row.actor_name || 'System'}</td>
              <td>
                <span style="display:inline-flex; align-items:center; gap:6px; padding:4px 10px; border-radius:999px; background:${canRestore ? '#eff6ff' : '#f8fafc'}; color:${canRestore ? '#1d4ed8' : '#475569'}; font-weight:700; font-size:0.74rem;">
                  ${row.action_type || 'UPDATED'}
                </span>
              </td>
              <td style="min-width:260px; color:#334155; line-height:1.45;">${details}</td>
              <td>
                ${canRestore
                  ? `<button onclick="restoreOrderCompletion(${row.id})" class="btn-action" style="padding:4px 10px; background:#0f766e;"><i class="bi bi-arrow-counterclockwise"></i> Restore</button>`
                  : `<span style="color:#94a3b8;">-</span>`}
              </td>
            </tr>
          `;
        }).join('');
      } catch (e) {
        if (body) {
          body.innerHTML = `<tr><td colspan="6" style="padding:24px; text-align:center; color:#dc2626;">${e.message}</td></tr>`;
        }
      }
    }

    async function confirmOrderCompletion(orderNo, factoryId) {
      if (!orderNo) return;
      if (!ensureSingleFactoryScope('confirm an order completion')) return;
      if (!confirm(`Confirm completion for ${orderNo}?\n\nThis will mark the order completed and remove it from the active Order Master list.`)) return;

      try {
        const res = await JPSMS.api.post('/orders/confirm-completion', {
          order_no: orderNo,
          factory_id: factoryId || null
        });
        if (!res.ok) throw new Error(res.error || 'Unable to confirm completion');
        JPSMS.toast(res.message || 'Order confirmed successfully.', 'success');
        loadMasterData();
      } catch (e) {
        JPSMS.toast(e.message, 'error');
      }
    }

    /* ── Superadmin: Confirm ALL pending orders at once ── */
    async function confirmAllOrders() {
      if (!JPSMS.auth.isSuperadmin()) return;
      if (!ensureSingleFactoryScope('confirm all orders')) return;

      // Gather all rows currently awaiting confirmation from the table
      const pending = [];
      if (masterTable) {
        masterTable.rows().every(function () {
          const d = this.data();
          if (d && d.completion_confirmation_required === true) {
            pending.push({ orderNo: d.or_jr_no || d.order_no || '', factoryId: d.factory_id || null });
          }
        });
      }

      if (pending.length === 0) {
        JPSMS.toast('No orders awaiting confirmation.', 'info');
        return;
      }

      if (!confirm(`Confirm ALL ${pending.length} pending order${pending.length > 1 ? 's' : ''} at once?\n\nThis will mark all of them as completed and remove them from the active Order Master list.`)) return;

      const btn = document.getElementById('confirmAllBtn');
      if (btn) { btn.disabled = true; btn.innerHTML = '<i class="bi bi-hourglass-split"></i> Confirming…'; }

      let done = 0, failed = 0;
      for (const { orderNo, factoryId } of pending) {
        try {
          const res = await JPSMS.api.post('/orders/confirm-completion', { order_no: orderNo, factory_id: factoryId });
          if (res.ok) done++; else failed++;
        } catch { failed++; }
      }

      if (btn) { btn.disabled = false; btn.innerHTML = '<i class="bi bi-check2-all"></i> Confirm All'; }

      if (failed === 0) {
        JPSMS.toast(`✅ ${done} order${done > 1 ? 's' : ''} confirmed successfully.`, 'success');
      } else {
        JPSMS.toast(`Confirmed ${done}, failed ${failed}. Reload to check.`, 'warning');
      }
      loadMasterData();
    }

    async function restoreOrderCompletion(historyId) {
      if (!historyId) return;
      if (!confirm('Restore this completed order back into Order Master?')) return;

      try {
        const res = await JPSMS.api.post('/orders/restore-completion', {
          history_id: historyId
        });
        if (!res.ok) throw new Error(res.error || 'Unable to restore completion');
        JPSMS.toast(res.message || 'Order restored successfully.', 'success');
        await openOrderCompletionHistory();
        if (currentType === 'orders') {
          loadMasterData();
        }
      } catch (e) {
        JPSMS.toast(e.message, 'error');
      }
    }

    async function setOrderPriority(orderNo, factoryId, priority) {
      if (!orderNo || !priority) return;
      if (!ensureSingleFactoryScope('change order priority')) return;

      const normalizedPriority = String(priority).trim();
      const label = normalizedPriority === 'High' ? 'High Priority' : normalizedPriority;
      if (!confirm(`Set ${orderNo} as ${label}?`)) return;

      try {
        const res = await JPSMS.api.post('/orders/priority', {
          order_no: orderNo,
          factory_id: factoryId || null,
          priority: normalizedPriority
        });
        if (!res.ok) throw new Error(res.error || 'Unable to update priority');
        JPSMS.toast(res.message || 'Priority updated.', 'success');
        if (currentType === 'orders') loadMasterData();
      } catch (e) {
        JPSMS.toast(e.message, 'error');
      }
    }

    // Order Master row detail drawer: required moulds, plans per mould (machine, dates,
    // planned by) and DPR produced vs planned. Data from GET /api/orders/detail.
    window.openOrderDetail = async function (orderNo) {
      const esc = v => String(v ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
      const num = v => Number(v || 0).toLocaleString('en-IN');
      const dt = v => v ? moment(v).format('DD-MMM-YY') : '-';
      const id = 'orderDetailDrawer';
      document.getElementById(id)?.remove();
      const wrap = document.createElement('div');
      wrap.id = id;
      wrap.innerHTML = `
        <div class="odd-backdrop" onclick="document.getElementById('${id}').remove()"></div>
        <aside class="odd-panel">
          <div class="odd-head">
            <div><div class="odd-sub">Order detail</div><div class="odd-title">${esc(orderNo)}</div></div>
            <button class="odd-x" aria-label="Close" onclick="document.getElementById('${id}').remove()">&times;</button>
          </div>
          <div class="odd-body" id="${id}Body"><div class="odd-empty">Loading...</div></div>
        </aside>
        <style>
          #${id} .odd-backdrop { position:fixed; inset:0; background:rgba(15,23,42,.35); z-index:9998; }
          #${id} .odd-panel { position:fixed; top:0; right:0; height:100vh; width:560px; max-width:100vw; background:#fff; z-index:9999; display:flex; flex-direction:column; box-shadow:-8px 0 24px rgba(0,0,0,.15); }
          #${id} .odd-head { display:flex; justify-content:space-between; align-items:center; padding:14px 18px; border-bottom:1px solid #e2e8f0; background:#f8fafc; }
          #${id} .odd-sub { font-size:.72rem; color:#64748b; font-weight:600; text-transform:uppercase; }
          #${id} .odd-title { font-size:1.05rem; font-weight:700; color:#0f172a; }
          #${id} .odd-x { border:none; background:none; font-size:1.5rem; cursor:pointer; color:#475569; }
          #${id} .odd-body { padding:14px 18px; overflow-y:auto; flex:1; }
          #${id} .odd-kpis { display:grid; grid-template-columns:repeat(3,1fr); gap:8px; margin-bottom:14px; }
          #${id} .odd-kpi { background:#f8fafc; border-radius:8px; padding:8px 10px; }
          #${id} .odd-kpi span { display:block; font-size:.7rem; color:#64748b; font-weight:600; }
          #${id} .odd-kpi b { font-size:1.1rem; color:#0f172a; }
          #${id} .odd-mould { border:1px solid #e2e8f0; border-radius:8px; margin-bottom:10px; overflow-x:auto; }
          #${id} .odd-mh { display:flex; justify-content:space-between; gap:8px; padding:8px 10px; background:#f8fafc; border-bottom:1px solid #e2e8f0; font-size:.82rem; font-weight:700; color:#0f172a; }
          #${id} .odd-pill { font-size:.7rem; padding:2px 8px; border-radius:999px; font-weight:700; white-space:nowrap; }
          #${id} table { width:100%; border-collapse:collapse; font-size:.76rem; }
          #${id} td, #${id} th { padding:6px 10px; text-align:left; border-bottom:1px solid #f1f5f9; }
          #${id} th { color:#64748b; font-weight:600; }
          #${id} .odd-empty { padding:10px; color:#64748b; font-size:.8rem; }
        </style>`;
      document.body.appendChild(wrap);
      const body = document.getElementById(id + 'Body');

      let data;
      try {
        data = await JPSMS.api.get(`/orders/detail?order_no=${encodeURIComponent(orderNo)}`);
        if (!data || data.ok === false) throw new Error((data && data.error) || 'Request failed');
      } catch (e) {
        body.innerHTML = `<div class="odd-empty" style="color:#dc2626">Couldn't load the order detail. ${esc(e.message)}</div>`;
        return;
      }

      const plans = data.plans || [];
      const moulds = data.moulds || [];
      const key = v => String(v || '').trim().toUpperCase();
      const groups = new Map();
      for (const md of moulds) groups.set(key(md.mould_name || md.mould_no), { name: md.mould_name || md.mould_no, required: md, plans: [] });
      for (const pl of plans) {
        const k = key(pl.mould_name || pl.mould_code);
        if (!groups.has(k)) groups.set(k, { name: pl.mould_name || pl.mould_code || '-', required: null, plans: [] });
        groups.get(k).plans.push(pl);
      }

      const plannedQty = plans.reduce((a, p) => a + Number(p.plan_qty || 0), 0);
      const goodQty = plans.reduce((a, p) => a + Number(p.good_qty || 0), 0);
      const plannedMoulds = [...groups.values()].filter(g => g.plans.length).length;
      const pct = plannedQty ? Math.round((goodQty / plannedQty) * 100) : 0;

      const mouldHtml = [...groups.values()].map(g => {
        const pill = g.plans.length
          ? '<span class="odd-pill" style="background:#dcfce7; color:#166534">Planned</span>'
          : '<span class="odd-pill" style="background:#fee2e2; color:#b91c1c">Not planned</span>';
        const rows = g.plans.length
          ? `<table><tr><th>Machine</th><th>Start - end</th><th>Plan qty</th><th>Produced</th><th>Status</th><th>Planned by</th></tr>
              ${g.plans.map(p => `<tr>
                <td><b>${esc(p.machine || '-')}</b>${p.source_factory_id ? `<div style="font-size:11px;color:#7c3aed;font-weight:600">Transfer ${esc(p.transfer_from || '')} → ${esc(p.factory_name || '')}</div>` : ''}</td>
                <td>${dt(p.start_date)} - ${dt(p.end_date)}</td>
                <td>${num(p.plan_qty)}</td>
                <td title="Reject ${num(p.reject_qty)}${p.last_dpr ? ', last DPR ' + dt(p.last_dpr) : ''}">${num(p.good_qty)}</td>
                <td>${esc(p.status || '-')}</td>
                <td>${esc(p.created_by || '-')}<div style="color:#94a3b8">${dt(p.created_at)}</div></td>
              </tr>`).join('')}</table>`
          : `<div class="odd-empty">No plan yet${g.required && g.required.machine_name ? ' · suggested machine ' + esc(g.required.machine_name) : ''}.</div>`;
        return `<div class="odd-mould"><div class="odd-mh"><span>${esc(g.name)}</span>${pill}</div>${rows}</div>`;
      }).join('') || '<div class="odd-empty">No moulds or plans found for this order.</div>';

      body.innerHTML = `
        <div class="odd-kpis">
          <div class="odd-kpi"><span>Moulds planned</span><b>${plannedMoulds} / ${groups.size}</b></div>
          <div class="odd-kpi"><span>Planned qty</span><b>${num(plannedQty)}</b></div>
          <div class="odd-kpi"><span>Produced (DPR)</span><b>${num(goodQty)} <small style="font-size:.7rem; color:#64748b">${pct}%</small></b></div>
        </div>
        ${mouldHtml}
        <a href="planning.html?order=${encodeURIComponent(orderNo)}" class="btn-action" style="display:inline-block; margin-top:6px; background:#2563eb; color:#fff; text-decoration:none; padding:6px 12px">Open in Planning Board</a>`;
    };

    // --- Order Plan View Modal ---
    window.viewOrderPlan = function (orderNo, detailsEncoded) {
      const details = JSON.parse(decodeURIComponent(detailsEncoded));

      // Build Markup
      const modalId = 'orderPlanModal';
      const old = document.getElementById(modalId);
      if (old) old.remove();

      let rowsHtml = '';
      if (!details.length) {
        rowsHtml = '<tr><td colspan="4" style="text-align:center; padding:20px; color:#64748b">No active plans found for this order.</td></tr>';
      } else {
        rowsHtml = details.map(d => `
            <tr style="border-bottom:1px solid #e2e8f0">
               <td style="padding:8px">${d.mould || '-'}</td>
               <td style="padding:8px; font-weight:600">${d.machine || '-'}</td>
               <td style="padding:8px">${d.startDate ? new Date(d.startDate).toLocaleDateString() : '-'}</td>
               <td style="padding:8px"><span class="tag ${d.status}">${d.status}</span></td>
            </tr>
          `).join('');
      }

      const mk = `
       <div id="${modalId}" style="position:fixed; top:0; left:0; width:100vw; height:100vh; background:rgba(0,0,0,0.5); z-index:9999; display:flex; align-items:center; justify-content:center; backdrop-filter:blur(2px)">
           <div style="background:white; border-radius:12px; width:600px; max-width:95%; overflow:hidden; box-shadow:0 25px 50px -12px rgba(0,0,0,0.25); animation: popIn 0.2s ease-out">
               <div style="padding:16px 24px; background:#f8fafc; border-bottom:1px solid #e2e8f0; display:flex; justify-content:space-between; align-items:center">
                  <div style="font-weight:700; color:#0f172a; font-size:1.1rem">Plan Details: ${orderNo}</div>
                  <button onclick="document.getElementById('${modalId}').remove()" style="border:none; background:none; cursor:pointer; font-size:1.2rem">&times;</button>
               </div>
               <div style="padding:0; max-height:60vh; overflow-y:auto">
                   <table style="width:100%; border-collapse:collapse; font-size:0.85rem">
                       <thead style="background:#f1f5f9; position:sticky; top:0">
                          <tr>
                             <th style="padding:8px; text-align:left; color:#64748b; font-size:0.75rem; text-transform:uppercase">Mould</th>
                             <th style="padding:8px; text-align:left; color:#64748b; font-size:0.75rem; text-transform:uppercase">Machine</th>
                             <th style="padding:8px; text-align:left; color:#64748b; font-size:0.75rem; text-transform:uppercase">Start Date</th>
                             <th style="padding:8px; text-align:left; color:#64748b; font-size:0.75rem; text-transform:uppercase">Status</th>
                          </tr>
                       </thead>
                       <tbody>
                          ${rowsHtml}
                       </tbody>
                   </table>
               </div>
               <div style="padding:16px 24px; border-top:1px solid #e2e8f0; text-align:right">
                   <button onclick="document.getElementById('${modalId}').remove()" class="btn-action">Close</button>
               </div>
           </div>
       </div>`;

      document.body.insertAdjacentHTML('beforeend', mk);
    };

    // --- Plant Closure Logic ---
    window.openPlantClosureModal = async function() {
      document.getElementById('pc-date').valueAsDate = new Date();
      document.getElementById('plantClosureModal').style.display = 'flex';
      
      // Populate dropdown dynamically with plants and lines
      try {
          const res = await JPSMS.api.get('/machines');
          const sel = document.getElementById('pc-plant');
          sel.innerHTML = '<option value="All">All Plants (Factory Shutdown)</option>';
          
          const ogPlants = document.createElement('optgroup');
          ogPlants.label = 'Plants';
          ['B', 'C', 'E', 'F'].forEach(p => ogPlants.appendChild(new Option('Plant ' + p, p)));
          sel.appendChild(ogPlants);
          
          if (res.ok && res.data && res.data.length > 0) {
              const lines = [...new Set(res.data.map(m => m.line).filter(Boolean))].sort();
              if (lines.length > 0) {
                  const ogLines = document.createElement('optgroup');
                  ogLines.label = 'Specific Lines';
                  lines.forEach(l => ogLines.appendChild(new Option('Line ' + l, l)));
                  sel.appendChild(ogLines);
              }
          }
      } catch(e) { console.error('Error loading lines for closure modal', e); }

      loadPlantClosures();
    };

    async function loadPlantClosures() {
      try {
        const res = await JPSMS.api.get('/admin/closed-plants');
        if (!res.ok) throw new Error(res.error);
        
        const body = document.getElementById('plantClosureBody');
        body.innerHTML = res.data.map(r => `
          <tr style="border-bottom:1px solid #f1f5f9">
            <td style="padding:10px">${moment(r.dpr_date_str || r.dpr_date).format('DD MMM YYYY')}</td>
            <td style="padding:10px"><span style="font-weight:700; color:#be185d">${r.plant === 'All' ? 'All Plants' : r.plant.includes('-') ? 'Line ' + r.plant : 'Plant ' + r.plant}</span></td>
            <td style="padding:10px">
              <span style="background:${r.shift==='Both'?'#fdf2f8':'#eff6ff'}; color:${r.shift==='Both'?'#be185d':'#2563eb'}; padding:2px 8px; border-radius:999px; font-weight:600">
                ${r.shift}
              </span>
            </td>
            <td style="padding:10px; color:#64748b">${r.remarks || '-'}</td>
            <td style="padding:10px; text-align:right">
              <button onclick="deletePlantClosure(${r.id})" style="border:none; background:none; color:#ef4444; cursor:pointer" title="Re-open Plant">
                <i class="bi bi-unlock"></i> Open
              </button>
            </td>
          </tr>
        `).join('');
        if (!res.data.length) body.innerHTML = '<tr><td colspan="5" style="padding:40px; text-align:center; color:#94a3b8">No active closures found.</td></tr>';
      } catch (e) { alert(e.message); }
    }

    async function savePlantClosure() {
      const payload = {
        dpr_date: document.getElementById('pc-date').value,
        plant: document.getElementById('pc-plant').value,
        shift: document.getElementById('pc-shift').value,
        remarks: document.getElementById('pc-remarks').value,
        closed_by: JPSMS.auth.getUser().username
      };
      
      if (!payload.dpr_date) return alert('Please select a date');
      
      try {
        const res = await JPSMS.api.post('/admin/close-plant', payload);
        if (res.ok) {
          document.getElementById('pc-remarks').value = '';
          loadPlantClosures();
        } else alert(res.error);
      } catch (e) { alert(e.message); }
    }

    async function deletePlantClosure(id) {
      if (!confirm('Re-open this plant for entries?')) return;
      try {
        const res = await JPSMS.api.delete('/admin/close-plant/' + id);
        if (res.ok) loadPlantClosures();
        else alert(res.error);
      } catch (e) { alert(e.message); }
    }