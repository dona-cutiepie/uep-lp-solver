/*
 * Linear Programming Simplex Solver  (UEP · BSIT 2E)
 * - Exact arithmetic with BigInt fractions (answers are proper or improper
 *   fractions only, never mixed numbers and never rounded decimals).
 * - Two-phase simplex method with step-by-step tableaus.
 * - Every pivot shows: ratio test, pivot column/row/element and a full
 *   pivot-elimination table (entry by entry).
 * - Variables are named x, y (2 variables) or s1, s2, s3, ... (3 or more; slack is then t1, t2, ...).
 */
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const form = $('solverForm');
  if (!form) return;

  const MAX_ITERATIONS = 500;
  const objectiveInput = $('objective');
  const constraintsBox = $('constraints');
  const resultMessage = $('resultMessage');
  const resultDetails = $('resultDetails');

  /* =====================================================================
   * EXACT FRACTIONS
   * ===================================================================== */
  const babs = (x) => (x < 0n ? -x : x);
  const bgcd = (a, b) => {
    a = babs(a);
    b = babs(b);
    while (b) [a, b] = [b, a % b];
    return a;
  };

  class Fr {
    constructor(n, d = 1n) {
      if (d === 0n) throw new Error('Division by zero.');
      if (d < 0n) { n = -n; d = -d; }
      const g = bgcd(n, d) || 1n;
      this.n = n / g;
      this.d = d / g;
    }
    add(o) { return new Fr(this.n * o.d + o.n * this.d, this.d * o.d); }
    sub(o) { return new Fr(this.n * o.d - o.n * this.d, this.d * o.d); }
    mul(o) { return new Fr(this.n * o.n, this.d * o.d); }
    div(o) { return new Fr(this.n * o.d, this.d * o.n); }
    neg() { return new Fr(-this.n, this.d); }
    inv() { return new Fr(this.d, this.n); }
    sign() { return this.n > 0n ? 1 : this.n < 0n ? -1 : 0; }
    isZero() { return this.n === 0n; }
    isInt() { return this.d === 1n; }
    cmp(o) {
      const l = this.n * o.d;
      const r = o.n * this.d;
      return l < r ? -1 : l > r ? 1 : 0;
    }
    num() { return Number(this.n) / Number(this.d); }
    // Proper / improper fraction text only: "-3/2", "7", "1/6".
    toString() { return this.d === 1n ? String(this.n) : `${this.n}/${this.d}`; }
  }

  const ZERO = new Fr(0n);
  const ONE = new Fr(1n);

  // "12.34" -> 617/50 (exact).
  function decimalToFr(text) {
    const [whole, frac = ''] = text.split('.');
    return new Fr(BigInt((whole || '0') + frac), 10n ** BigInt(frac.length));
  }

  // A fraction used as a multiplier is wrapped in brackets: 2 -> 2, 1/2 -> (1/2).
  const nb = (f) => (f.sign() < 0 ? `(${f})` : String(f));
  const par = (f) => (f.isInt() && f.sign() >= 0 ? String(f) : `(${f})`);

  /* =====================================================================
   * INPUT PARSING
   * ===================================================================== */
  function parseScalar(raw, label) {
    const value = String(raw).trim().replace(/−/g, '-');
    const m = value.match(
      /^([+-]?)(\d+(?:\.\d*)?|\.\d+)(?:\s*\/\s*([+-]?)(\d+(?:\.\d*)?|\.\d+))?$/
    );
    if (!m) {
      throw new Error(`${label}: enter a number or fraction, such as 2, -1.5, or 3/4.`);
    }
    let top = decimalToFr(m[2]);
    if (m[1] === '-') top = top.neg();
    if (m[4] === undefined) return top;
    let bottom = decimalToFr(m[4]);
    if (m[3] === '-') bottom = bottom.neg();
    if (bottom.isZero()) throw new Error(`${label}: the denominator cannot be 0.`);
    return top.div(bottom);
  }

  function parseCoefficients(value, label) {
    const parts = String(value).split(',').map((s) => s.trim());
    if (!parts.length || parts.some((s) => s === '')) {
      throw new Error(`${label}: enter coefficients separated by commas (example: 1/2, 3/4, 2).`);
    }
    return parts.map((p, i) => parseScalar(p, `${label}, coefficient ${i + 1}`));
  }

  // x, y for two variables; s1, s2, s3, ... for three or more (slack variables
  // are then named t1, t2, ... so the names never clash).
  function variableNames(n) {
    if (n === 1) return ['x'];
    if (n === 2) return ['x', 'y'];
    return Array.from({ length: n }, (_, i) => `s${i + 1}`);
  }
  function readModel() {
    const objective = parseCoefficients(objectiveInput.value, 'Objective function');
    const goal = $('goal').value;
    const raw = { goal, objective: objectiveInput.value.trim(), constraints: [] };

    const constraints = [...constraintsBox.querySelectorAll('.constraint-row')].map((row, i) => {
      const coeffText = row.querySelector('.coefficients').value;
      const coeffs = parseCoefficients(coeffText, `Constraint ${i + 1}`);
      if (coeffs.length !== objective.length) {
        throw new Error(
          `Constraint ${i + 1} has ${coeffs.length} coefficient(s), but the objective function has ${objective.length} variable(s). Enter exactly ${objective.length}.`
        );
      }
      const rhsText = row.querySelector('.rhs').value;
      if (rhsText.trim() === '') {
        throw new Error(`Enter a valid right-hand-side value for constraint ${i + 1}.`);
      }
      const relation = row.querySelector('.relation').value;
      raw.constraints.push({ a: coeffText.trim(), relation, b: rhsText.trim() });
      return { a: coeffs, relation, b: parseScalar(rhsText, `Constraint ${i + 1} right-hand side`) };
    });

    if (!constraints.length) throw new Error('Add at least one constraint.');
    return { objective, goal, constraints, names: variableNames(objective.length), raw };
  }

  /* =====================================================================
   * ADD / REMOVE CONSTRAINT ROWS
   * ===================================================================== */
  function addConstraint(values = {}) {
    const row = document.createElement('div');
    row.className = 'constraint-row';
    row.innerHTML = `
      <input class="coefficients" type="text" aria-label="Constraint coefficients" placeholder="Example: 2, 3" required>
      <select class="relation" aria-label="Constraint relation">
        <option value="<=">≤</option>
        <option value=">=">≥</option>
        <option value="=">=</option>
      </select>
      <input class="rhs" type="text" inputmode="decimal" aria-label="Right hand side" placeholder="RHS" required>
      <button class="remove-constraint" type="button" aria-label="Remove constraint">×</button>`;
    if (values.a) row.querySelector('.coefficients').value = values.a;
    if (values.relation) row.querySelector('.relation').value = values.relation;
    if (values.b !== undefined) row.querySelector('.rhs').value = values.b;
    constraintsBox.appendChild(row);
  }

  /* =====================================================================
   * TEXT HELPERS
   * ===================================================================== */
  // 2x + 3y,  x1 - (1/2)x2, ...
  function expr(coefs, names) {
    let out = '';
    coefs.forEach((c, i) => {
      if (c.isZero()) return;
      const negative = c.sign() < 0;
      const a = negative ? c.neg() : c;
      const t = (a.isInt() ? (a.n === 1n ? '' : String(a.n)) : `(${a})`) + names[i];
      out += out === '' ? (negative ? '-' : '') + t : ` ${negative ? '−' : '+'} ${t}`;
    });
    return out || '0';
  }
  const relText = (r) => (r === '<=' ? '≤' : r === '>=' ? '≥' : '=');

  /* =====================================================================
   * SIMPLEX TABLEAU OPERATIONS
   * ===================================================================== */
  const cloneMatrix = (m) => m.map((r) => r.slice());

  function pivotOp(tableau, basis, pr, pc) {
    const p = tableau[pr][pc];
    tableau[pr] = tableau[pr].map((v) => v.div(p));
    for (let i = 0; i < tableau.length; i++) {
      if (i === pr) continue;
      const f = tableau[i][pc];
      if (f.isZero()) continue;
      tableau[i] = tableau[i].map((v, j) => v.sub(f.mul(tableau[pr][j])));
    }
    basis[pr - 1] = pc;
  }

  function makeObjectiveRow(tableau, basis, costs) {
    const width = tableau[0].length;
    const row = Array(width).fill(ZERO);
    for (let j = 0; j < costs.length; j++) row[j] = costs[j].neg();
    for (let i = 1; i < tableau.length; i++) {
      const cb = costs[basis[i - 1]];
      if (cb.isZero()) continue;
      for (let j = 0; j < width; j++) row[j] = row[j].add(cb.mul(tableau[i][j]));
    }
    tableau[0] = row;
  }

  // Everything needed to show "Solution of Pivot Elimination" for one pivot.
  function describeElimination(tableau, pr, pc, columns, basis, zLabel) {
    const p = tableau[pr][pc];
    const inverse = p.inv();
    const normalized = tableau[pr].map((v) => v.mul(inverse));
    const rowLabel = (r) => (r === 0 ? zLabel : columns[basis[r - 1]].name);

    const order = [];
    for (let r = 1; r < tableau.length; r++) if (r !== pr) order.push(r);
    order.push(0); // Z row last

    const others = order.map((r) => {
      const factor = tableau[r][pc];
      return {
        label: rowLabel(r),
        factor,
        old: tableau[r].slice(),
        result: tableau[r].map((v, j) => v.sub(factor.mul(normalized[j])))
      };
    });

    return {
      entering: columns[pc].name,
      leaving: columns[basis[pr - 1]].name,
      pivot: p,
      inverse,
      colNames: [...columns.map((c) => c.name), 'RHS'],
      oldPivotRow: tableau[pr].slice(),
      normalized,
      others
    };
  }

  // Basic feasible solution shown under each tableau.
  function basicInfo(tableau, basis, columns, phase, goal) {
    const width = columns.length;
    const values = columns.map(() => ZERO);
    basis.forEach((col, i) => { values[col] = tableau[i + 1][width]; });
    const z = tableau[0][width];
    const zText =
      phase === 1 ? `W = ${z}`
      : goal === 'min' ? `Z′ = ${z}  (so Z = ${z.neg()})`
      : `Z = ${z}`;
    return { values, zText };
  }

  function pushStep(steps, step) {
    steps.push({
      ...step,
      tableau: cloneMatrix(step.tableau),
      basis: step.basis.slice(),
      columns: step.columns.slice()
    });
  }

  function runSimplex(tableau, basis, columns, costs, steps, phase, goal) {
    const width = columns.length;
    const zLabel = phase === 1 ? 'W' : goal === 'min' ? 'Z′' : 'Z';
    makeObjectiveRow(tableau, basis, costs);

    for (let iter = 0; iter < MAX_ITERATIONS; iter++) {
      // Pivot column: most negative entry in the objective row (artificials never enter).
      let entering = -1;
      let best = ZERO;
      for (let j = 0; j < width; j++) {
        if (columns[j].kind === 'artificial') continue;
        if (tableau[0][j].cmp(best) < 0) { best = tableau[0][j]; entering = j; }
      }

      const common = {
        phase, zLabel, iter, tableau, basis, columns,
        ...basicInfo(tableau, basis, columns, phase, goal)
      };

      if (entering === -1) {
        pushStep(steps, {
          ...common,
          final: true,
          note: phase === 1
            ? 'Phase I is optimal: no negative entries remain in the W row. If W = 0, every artificial variable is 0 and the model is feasible.'
            : `Optimal tableau reached: no negative entries remain in the ${zLabel} row.`
        });
        return { status: 'optimal' };
      }

      // Pivot row: smallest ratio RHS ÷ (positive entry of the pivot column).
      let leavingRow = -1;
      let bestRatio = null;
      const ratioInfo = [];
      for (let i = 1; i < tableau.length; i++) {
        const coef = tableau[i][entering];
        const rhs = tableau[i][width];
        const name = columns[basis[i - 1]].name;
        if (coef.sign() > 0) {
          const ratio = rhs.div(coef);
          ratioInfo.push({ name, coef, rhs, ratio });
          if (
            bestRatio === null ||
            ratio.cmp(bestRatio) < 0 ||
            (ratio.cmp(bestRatio) === 0 && basis[i - 1] < basis[leavingRow - 1])
          ) {
            bestRatio = ratio;
            leavingRow = i;
          }
        } else {
          ratioInfo.push({ name, coef, rhs, ratio: null });
        }
      }

      if (leavingRow === -1) {
        pushStep(steps, {
          ...common,
          pivotCol: entering,
          ratioInfo,
          unbounded: true,
          note: `Every entry in column ${columns[entering].name} is 0 or negative, so there is no ratio. The column can grow forever: the model is unbounded.`
        });
        return { status: 'unbounded', entering };
      }

      const elimination = describeElimination(tableau, leavingRow, entering, columns, basis, zLabel);

      pushStep(steps, {
        ...common,
        pivotCol: entering,
        pivotRow: leavingRow,
        enteringValue: tableau[0][entering],
        ratioInfo,
        minRatio: bestRatio,
        elimination
      });

      pivotOp(tableau, basis, leavingRow, entering);
    }
    return { status: 'iteration-limit' };
  }

  /* =====================================================================
   * SOLVE (TWO-PHASE SIMPLEX)
   * ===================================================================== */
  function solve(model) {
    const n = model.objective.length;
    const names = model.names;

    const rows = model.constraints.map((c) => ({ a: c.a.slice(), relation: c.relation, b: c.b }));

    // Make every RHS non-negative.
    rows.forEach((r) => {
      if (r.b.sign() < 0) {
        r.a = r.a.map((v) => v.neg());
        r.b = r.b.neg();
        r.relation = r.relation === '<=' ? '>=' : r.relation === '>=' ? '<=' : '=';
      }
    });

    const columns = names.map((nm, i) => ({ name: nm, kind: 'decision', idx: i }));
    let s = 0, e = 0, a = 0;
    rows.forEach((r) => {
      if (r.relation === '<=') {
        columns.push({ name: `${n >= 3 ? 't' : 's'}${++s}`, kind: 'slack' });
        r.slack = columns.length - 1;
      } else if (r.relation === '>=') {
        columns.push({ name: `e${++e}`, kind: 'surplus' });
        r.surplus = columns.length - 1;
      }
    });
    rows.forEach((r) => {
      if (r.relation !== '<=') {
        columns.push({ name: `a${++a}`, kind: 'artificial' });
        r.art = columns.length - 1;
      }
    });

    const zl = model.goal === 'min' ? 'Z′' : 'Z';
    const rowCoefs = model.objective.map((c) => (model.goal === 'min' ? c : c.neg()));
    const objEq = `${zl} ${expr(rowCoefs, names).startsWith('-') ? '− ' + expr(rowCoefs, names).slice(1) : '+ ' + expr(rowCoefs, names)} = 0`;
    const standard = {
      objective: objEq,
      rows: rows.map((r) => {
        let t = expr(r.a, names);
        if (r.relation === '<=') t += ` + ${columns[r.slack].name}`;
        else if (r.relation === '>=') t += ` − ${columns[r.surplus].name} + ${columns[r.art].name}`;
        else t += ` + ${columns[r.art].name}`;
        return `${t} = ${r.b}`;
      })
    };
    const width = columns.length;
    const tableau = [Array(width + 1).fill(ZERO)];
    const basis = [];
    rows.forEach((r) => {
      const line = Array(width + 1).fill(ZERO);
      r.a.forEach((v, j) => { line[j] = v; });
      if (r.relation === '<=') {
        line[r.slack] = ONE;
        basis.push(r.slack);
      } else {
        if (r.relation === '>=') line[r.surplus] = ONE.neg();
        line[r.art] = ONE;
        basis.push(r.art);
      }
      line[width] = r.b;
      tableau.push(line);
    });

    const steps = [];
    const twoPhase = columns.some((c) => c.kind === 'artificial');
    const out = (obj) => ({ steps, twoPhase, standard, ...obj });

    /* ---------- PHASE I ---------- */
    if (twoPhase) {
      const costs1 = columns.map((c) => (c.kind === 'artificial' ? ONE.neg() : ZERO));
      const p1 = runSimplex(tableau, basis, columns, costs1, steps, 1, model.goal);
      if (p1.status !== 'optimal') return out({ status: p1.status, columns });

      if (tableau[0][width].sign() < 0) {
        return out({ status: 'infeasible', columns });
      }

      // Pivot remaining (zero-valued) artificial variables out of the basis.
      for (let i = basis.length - 1; i >= 0; i--) {
        if (columns[basis[i]].kind !== 'artificial') continue;
        const rowIndex = i + 1;
        let rep = -1;
        for (let j = 0; j < columns.length; j++) {
          if (columns[j].kind !== 'artificial' && !tableau[rowIndex][j].isZero()) { rep = j; break; }
        }
        const info = basicInfo(tableau, basis, columns, 1, model.goal);
        if (rep >= 0) {
          const elimination = describeElimination(tableau, rowIndex, rep, columns, basis, 'W');
          pushStep(steps, {
            phase: 'cleanup', zLabel: 'W', iter: null, tableau, basis, columns, ...info,
            pivotCol: rep, pivotRow: rowIndex,
            enteringValue: tableau[0][rep],
            elimination,
            note: `Artificial variable ${columns[basis[i]].name} is still basic at value 0. Pivot on ${columns[rep].name} (a non-zero entry in its row) to remove it from the basis.`
          });
          pivotOp(tableau, basis, rowIndex, rep);
        } else {
          pushStep(steps, {
            phase: 'cleanup', zLabel: 'W', iter: null, tableau, basis, columns, ...info,
            note: `Row ${rowIndex} has only zeros in the non-artificial columns, so this constraint is redundant and the row is removed.`
          });
          tableau.splice(rowIndex, 1);
          basis.splice(i, 1);
        }
      }
    }

    // Drop the artificial columns.
    const keep = columns.map((c, i) => (c.kind !== 'artificial' ? i : -1)).filter((i) => i >= 0);
    const newColumns = keep.map((i) => columns[i]);
    const newTableau = tableau.map((row) => keep.map((i) => row[i]).concat(row[columns.length]));
    const newBasis = basis.map((old) => keep.indexOf(old));
    if (newBasis.some((v) => v < 0)) return out({ status: 'infeasible', columns: newColumns });

    /* ---------- PHASE II ---------- */
    const costs2 = newColumns.map((c) => {
      if (c.kind !== 'decision') return ZERO;
      const v = model.objective[c.idx];
      return model.goal === 'min' ? v.neg() : v;
    });

    const p2 = runSimplex(newTableau, newBasis, newColumns, costs2, steps, 2, model.goal);
    if (p2.status !== 'optimal') return out({ status: p2.status, columns: newColumns });

    const values = Array(n).fill(ZERO);
    newBasis.forEach((col, i) => {
      if (newColumns[col].kind === 'decision') {
        values[newColumns[col].idx] = newTableau[i + 1][newColumns.length];
      }
    });
    const objectiveValue = model.objective.reduce((sum, c, i) => sum.add(c.mul(values[i])), ZERO);

    const zRhs = newTableau[0][newColumns.length];
    const tableauZ = model.goal === 'min' ? zRhs.neg() : zRhs;
    return out({ status: 'optimal', values, objectiveValue, tableauZ, columns: newColumns });
  }

  /* =====================================================================
   * RENDERING: TABLEAUS + PIVOT ELIMINATION
   * ===================================================================== */
  function renderElimination(el) {
    const head = el.others
      .map((o) => `<th>${o.label} = ${o.label} − ${el.entering}(P<sub>${o.label}</sub>)<small>P<sub>${o.label}</sub> = ${o.factor}</small></th>`)
      .join('');

    const body = el.colNames.map((name, j) => {
      const pivotCell = `${el.oldPivotRow[j]}(${el.inverse}) = <b>${el.normalized[j]}</b>`;
      const cells = el.others.map((o) =>
        `<td>${o.old[j]} − ${nb(el.normalized[j])}(${o.factor}) = <b>${o.result[j]}</b></td>`
      ).join('');
      return `<tr><td class="elim-col">${name}</td><td>${pivotCell}</td>${cells}</tr>`;
    }).join('');

    return `
      <div class="pivot-elimination">
        <h5>Step-by-step Pivot Elimination</h5>
        <p class="elim-text">
          <b>Step 1.</b> Multiply the pivot row (${el.leaving}) by 1/k, where k = ${el.pivot}.
          So 1/k = ${el.inverse}. The pivot element becomes 1 and the row becomes the new <b>${el.entering}</b> row.<br>
          <b>Step 2.</b> For every other row: new row = old row − (new ${el.entering} row)(P), where P is that row's entry in the pivot column.
          This makes the rest of the pivot column 0.
        </p>
        <div class="elim-wrap">
          <table class="elim-table">
            <thead>
              <tr>
                <th>Column</th>
                <th>${el.leaving}(${el.inverse}) → ${el.entering}<small>1/k = ${el.inverse}</small></th>
                ${head}
              </tr>
            </thead>
            <tbody>${body}</tbody>
          </table>
        </div>
      </div>`;
  }

  function renderTable(step, index, twoPhase) {
    const cols = step.columns;
    const rows = step.tableau;
    const hasRatio = !!step.ratioInfo;
    const pc = step.pivotCol === undefined ? null : step.pivotCol;
    const pr = step.pivotRow === undefined ? null : step.pivotRow;

    const headers = cols.map((c, j) =>
      `<th class="${pc === j ? 'pivot-column' : ''}">${c.name}${pc === j ? '<small>enters</small>' : ''}</th>`
    ).join('');

    const order = rows.map((_, r) => r).slice(1).concat(0); // Z row at the bottom
    const hasPelim = pr !== null;
    const body = order.map((r) => {
      const row = rows[r];
      const isZ = r === 0;
      const basic = isZ ? step.zLabel : cols[step.basis[r - 1]].name;
      const cells = row.slice(0, cols.length).map((v, c) => {
        const isPivot = pr === r && pc === c;
        const cls = [
          isPivot ? 'pivot-cell' : '',
          pr === r ? 'pivot-row-cell' : '',
          pc === c ? 'pivot-col-cell' : ''
        ].join(' ');
        return `<td class="${cls}">${v}${isPivot ? '<span class="pivot-tag">PIVOT</span>' : ''}</td>`;
      }).join('');

      let ratioCell = '';
      if (hasRatio) {
        if (isZ) ratioCell = '<td class="ratio-cell"></td>';
        else {
          const info = step.ratioInfo[r - 1];
          ratioCell = `<td class="ratio-cell ${pr === r ? 'ratio-min' : ''}">${info.ratio === null ? '—' : info.ratio}</td>`;
        }
      }

      const pelimCell = hasPelim
        ? `<td class="ratio-cell ${pr === r ? 'ratio-min' : ''}">${pr === r ? `1/k = ${rows[pr][pc].inv()}` : ''}</td>`
        : '';

      return `<tr class="${isZ ? 'z-row' : ''} ${pr === r ? 'selected-pivot-row' : ''}">
        <th>${basic}${pr === r ? '<small>exits</small>' : ''}</th>${cells}
        <td class="rhs-cell">${row[cols.length]}</td>${ratioCell}${pelimCell}</tr>`;
    }).join('');

    // Title
    let title = `Tableau ${index + 1}`;
    if (step.phase === 'cleanup') {
      title += ' · Remove artificial variable';
    } else {
      if (twoPhase) title += step.phase === 1 ? ' · Phase I' : ' · Phase II';
      title += ` · Iteration ${step.iter}`;
      if (step.iter === 0) title += ' (initial)';
      if (step.final) title += ' (optimal)';
    }

    // Current solution: nonbasic variables are 0.
    const solutionLine = cols
      .map((c, j) => `${c.name} = ${step.values[j]}`)
      .join(', ');

    let ratioPanel = '';
    if (hasRatio) {
      ratioPanel = `
        <div class="ratio-panel">
          <b>Ratio test</b> (RHS ÷ positive entry in the pivot column ${cols[pc].name})
          <div class="ratio-grid">
            ${step.ratioInfo.map((info, i) => {
              const chosen = pr === i + 1;
              const text = info.ratio === null
                ? `${info.name}: entry ${info.coef} is not positive → no ratio`
                : `${info.name}: ${info.rhs} ÷ ${info.coef} = <b>${info.ratio}</b>`;
              return `<span class="${chosen ? 'ratio-chosen' : ''}">${text}${chosen ? ' ← smallest' : ''}</span>`;
            }).join('')}
          </div>
        </div>`;
    }

    let pivotInfo = '';
    if (pc !== null && pr !== null) {
      const k = rows[pr][pc];
      pivotInfo = `
        <div class="pivot-info">
          <b>Pivot Information</b>
          <p>Pivot column: <strong>${cols[pc].name}</strong> (most negative entry in the ${step.zLabel} row: ${step.enteringValue})</p>
          <p>Pivot row: <strong>${cols[step.basis[pr - 1]].name}</strong> (smallest positive ratio${step.minRatio !== undefined ? `: ${step.minRatio}` : ''})</p>
          <p>Pivot element: <strong>${k}</strong></p>
          <p>Entering variable: <strong>${cols[pc].name}</strong> · Leaving variable: <strong>${cols[step.basis[pr - 1]].name}</strong></p>
          <p>Pivot elimination: multiply 1/k (where k = ${k}) to the entries in the pivot row, then clear the rest of the pivot column.</p>
        </div>`;
    }

    return `
      <section class="simplex-step">
        <h4>${title}</h4>
        <div class="simplex-table-wrap">
          <table class="simplex-table">
            <thead><tr><th>B.V</th>${headers}<th>RHS</th>${hasRatio ? '<th>Ratio<small>RHS ÷ C</small></th>' : ''}${hasPelim ? '<th>P.elim</th>' : ''}</tr></thead>
            <tbody>${body}</tbody>
          </table>
        </div>
        <p class="current-solution"><b>Current solution</b> (non-basic variables are 0): ${solutionLine}; ${step.zText}</p>
        ${step.note ? `<p class="simplex-help">${step.note}</p>` : ''}
        ${ratioPanel}
        ${pivotInfo}
        ${step.elimination ? renderElimination(step.elimination) : ''}
      </section>`;
  }

  /* =====================================================================
   * GRAPH (two decision variables: x and y)
   * ===================================================================== */
  function niceStep(raw) {
    const exp = Math.floor(Math.log10(raw));
    const f = raw / 10 ** exp;
    const nf = f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10;
    return nf * 10 ** exp;
  }

  function axisRange(maxValue) {
    const target = maxValue > 0 ? maxValue * 1.2 : 1;
    const step = niceStep(target / 5);
    const max = Math.ceil(target / step - 1e-9) * step;
    const ticks = [];
    for (let v = 0; v <= max + step / 1000; v += step) ticks.push(Math.round(v / step) * step);
    return { max, ticks };
  }

  const tickText = (v) => {
    const t = v.toFixed(6);
    return String(decimalToFr(t));
  };

  function renderGraph(model, result) {
    if (model.objective.length !== 2) {
      return `
        <section class="simplex-step">
          <h4>Graphical Representation</h4>
          <p>The graph is available for models with exactly two decision variables (x and y).
          This model has ${model.objective.length} variable(s), so its solution is shown in the tableaus and verification instead.</p>
        </section>`;
    }

    const cons = model.constraints.map((c) => ({ a: c.a[0], b: c.a[1], r: c.b, rel: c.relation }));

    /* --- exact corner points of the feasible region --- */
    const boundary = [
      ...cons.map((c) => ({ a: c.a, b: c.b, r: c.r })),
      { a: ONE, b: ZERO, r: ZERO },
      { a: ZERO, b: ONE, r: ZERO }
    ];
    const isFeasible = (x, y) =>
      x.sign() >= 0 && y.sign() >= 0 &&
      cons.every((c) => {
        const k = c.a.mul(x).add(c.b.mul(y)).cmp(c.r);
        return c.rel === '<=' ? k <= 0 : c.rel === '>=' ? k >= 0 : k === 0;
      });

    const corners = [];
    const seen = new Set();
    for (let i = 0; i < boundary.length; i++) {
      for (let j = i + 1; j < boundary.length; j++) {
        const p = boundary[i], q = boundary[j];
        const det = p.a.mul(q.b).sub(q.a.mul(p.b));
        if (det.isZero()) continue;
        const x = p.r.mul(q.b).sub(q.r.mul(p.b)).div(det);
        const y = p.a.mul(q.r).sub(q.a.mul(p.r)).div(det);
        const key = `${x}|${y}`;
        if (!seen.has(key) && isFeasible(x, y)) { seen.add(key); corners.push({ x, y }); }
      }
    }

    /* --- axis ranges --- */
    const optX = result.values[0], optY = result.values[1];
    const xs = [optX.num(), ...corners.map((c) => c.x.num())];
    const ys = [optY.num(), ...corners.map((c) => c.y.num())];
    const ax = axisRange(Math.max(...xs));
    const ay = axisRange(Math.max(...ys));
    const xMax = ax.max, yMax = ay.max;

    const W = 660, H = 460, L = 66, R = 26, T = 26, B = 56;
    const sx = (x) => L + (x / xMax) * (W - L - R);
    const sy = (y) => H - B - (y / yMax) * (H - T - B);
    const f2 = (v) => v.toFixed(2);

    /* --- feasible polygon: clip the plot box by every constraint --- */
    let polygon = [[0, 0], [xMax, 0], [xMax, yMax], [0, yMax]];
    const clip = (poly, a, b, r, keepLess) => {
      const val = ([x, y]) => a * x + b * y - r;
      const inside = (p) => (keepLess ? val(p) <= 1e-9 : val(p) >= -1e-9);
      const out = [];
      for (let i = 0; i < poly.length; i++) {
        const cur = poly[i];
        const prev = poly[(i + poly.length - 1) % poly.length];
        const ci = inside(cur), pi = inside(prev);
        if (ci !== pi) {
          const pv = val(prev), cv = val(cur);
          const t = pv / (pv - cv);
          out.push([prev[0] + t * (cur[0] - prev[0]), prev[1] + t * (cur[1] - prev[1])]);
        }
        if (ci) out.push(cur);
      }
      return out;
    };
    cons.forEach((c) => {
      const a = c.a.num(), b = c.b.num(), r = c.r.num();
      if (c.rel === '<=') polygon = clip(polygon, a, b, r, true);
      else if (c.rel === '>=') polygon = clip(polygon, a, b, r, false);
      else polygon = clip(clip(polygon, a, b, r, true), a, b, r, false);
    });

    /* --- the part of a line a x + b y = r that lies inside the plot box --- */
    const segment = (a, b, r) => {
      const pts = [];
      const add = (x, y) => {
        if (x < -1e-9 || y < -1e-9 || x > xMax + 1e-9 || y > yMax + 1e-9) return;
        if (!pts.some(([px, py]) => Math.abs(px - x) < 1e-9 && Math.abs(py - y) < 1e-9)) pts.push([x, y]);
      };
      if (Math.abs(b) > 1e-12) { add(0, r / b); add(xMax, (r - a * xMax) / b); }
      if (Math.abs(a) > 1e-12) { add(r / a, 0); add((r - b * yMax) / a, yMax); }
      if (pts.length < 2) return null;
      let best = [pts[0], pts[1]], bestD = -1;
      for (let i = 0; i < pts.length; i++) {
        for (let j = i + 1; j < pts.length; j++) {
          const d = (pts[i][0] - pts[j][0]) ** 2 + (pts[i][1] - pts[j][1]) ** 2;
          if (d > bestD) { bestD = d; best = [pts[i], pts[j]]; }
        }
      }
      return best;
    };

    /* --- grid and tick labels --- */
    const grid = [];
    ax.ticks.forEach((v) => {
      grid.push(`<line x1="${f2(sx(v))}" y1="${T}" x2="${f2(sx(v))}" y2="${H - B}" class="graph-grid"/>
        <text x="${f2(sx(v))}" y="${H - B + 20}" text-anchor="middle" class="graph-tick">${tickText(v)}</text>`);
    });
    ay.ticks.forEach((v) => {
      grid.push(`<line x1="${L}" y1="${f2(sy(v))}" x2="${W - R}" y2="${f2(sy(v))}" class="graph-grid"/>
        <text x="${L - 10}" y="${f2(sy(v) + 4)}" text-anchor="end" class="graph-tick">${tickText(v)}</text>`);
    });

    /* --- constraint lines and labels --- */
    const lineSvg = cons.map((c, i) => {
      const seg = segment(c.a.num(), c.b.num(), c.r.num());
      if (!seg) return '';
      const [p, q] = seg;
      // label near the end that is further to the right (or higher)
      const end = p[0] > q[0] || (p[0] === q[0] && p[1] > q[1]) ? p : q;
      const start = end === p ? q : p;
      const lx = start[0] + (end[0] - start[0]) * 0.86;
      const ly = start[1] + (end[1] - start[1]) * 0.86;
      return `<line x1="${f2(sx(p[0]))}" y1="${f2(sy(p[1]))}" x2="${f2(sx(q[0]))}" y2="${f2(sy(q[1]))}" class="constraint-line"/>
        <text x="${f2(sx(lx) + 6)}" y="${f2(sy(ly) - 6)}" class="graph-label">C${i + 1}</text>`;
    }).join('');

    /* --- objective (iso-value) line through the optimal point --- */
    let objLine = '';
    const oa = model.objective[0].num(), ob = model.objective[1].num();
    if (Math.abs(oa) > 1e-12 || Math.abs(ob) > 1e-12) {
      const seg = segment(oa, ob, result.objectiveValue.num());
      if (seg) {
        objLine = `<line x1="${f2(sx(seg[0][0]))}" y1="${f2(sy(seg[0][1]))}" x2="${f2(sx(seg[1][0]))}" y2="${f2(sy(seg[1][1]))}" class="objective-line"/>`;
      }
    }

    const feasible = polygon.length >= 3
      ? `<polygon points="${polygon.map(([x, y]) => `${f2(sx(x))},${f2(sy(y))}`).join(' ')}" class="feasible-region"/>`
      : '';

    /* --- corner points --- */
    const label = (px, py, text, cls) => {
      const left = px > W - R - 110;
      const x = left ? px - 9 : px + 9;
      const y = py - 9 < T + 10 ? py + 18 : py - 9;
      return `<text x="${f2(x)}" y="${f2(y)}" text-anchor="${left ? 'end' : 'start'}" class="${cls}">${text}</text>`;
    };
    const cornerSvg = corners.map((c) => {
      const isOpt = c.x.cmp(optX) === 0 && c.y.cmp(optY) === 0;
      if (isOpt) return '';
      const px = sx(c.x.num()), py = sy(c.y.num());
      return `<circle cx="${f2(px)}" cy="${f2(py)}" r="4.5" class="corner-point"/>${label(px, py, `(${c.x}, ${c.y})`, 'corner-label')}`;
    }).join('');

    const px = sx(optX.num()), py = sy(optY.num());

    const legend = cons.map((c, i) =>
      `<li><b>C${i + 1}</b>: ${expr([c.a, c.b], ['x', 'y'])} ${relText(c.rel)} ${c.r}</li>`
    ).join('');

    return `
      <section class="simplex-step graph-section">
        <h4>Graphical Representation</h4>
        <p>Feasible region, corner points and the optimal point for x and y.</p>
        <div class="graph-wrap">
          <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Graph of the feasible region and the optimal solution">
            <rect x="${L}" y="${T}" width="${W - L - R}" height="${H - T - B}" class="graph-plot"/>
            ${grid.join('')}
            ${feasible}
            ${lineSvg}
            ${objLine}
            <line x1="${L}" y1="${H - B}" x2="${W - R}" y2="${H - B}" class="graph-axis"/>
            <line x1="${L}" y1="${H - B}" x2="${L}" y2="${T}" class="graph-axis"/>
            ${cornerSvg}
            <circle cx="${f2(px)}" cy="${f2(py)}" r="8" class="optimal-point"/>
            ${label(px, py, `Optimal (${optX}, ${optY})`, 'optimal-label')}
            <text x="${(L + W - R) / 2}" y="${H - 10}" text-anchor="middle" class="graph-axis-title">x</text>
            <text x="16" y="${(T + H - B) / 2}" transform="rotate(-90 16 ${(T + H - B) / 2})" text-anchor="middle" class="graph-axis-title">y</text>
          </svg>
        </div>
        <ul class="graph-constraints">${legend}</ul>
        <p class="graph-legend">Green area: feasible region · Blue lines: constraint boundaries (C1, C2, …) · Small dots: corner points · Dashed line: objective line through the optimum · Gold point: optimal solution</p>
      </section>`;
  }

  /* =====================================================================
   * DISPLAY RESULTS
   * ===================================================================== */
  function showResult(model, result) {
    resultDetails.innerHTML = '';
    const names = model.names;

    if (result.status !== 'optimal') {
      const messages = {
        infeasible: 'No feasible solution exists. The constraints cannot all be satisfied at the same time.',
        unbounded: 'The objective is unbounded. The value can improve indefinitely without violating the constraints.',
        'iteration-limit': 'The iteration limit was reached. The solver stopped to avoid an endless calculation.'
      };
      resultMessage.className = 'result-placeholder result-error';
      resultMessage.textContent = messages[result.status] || 'The model could not be solved.';
      resultDetails.innerHTML =
        (result.steps.length ? '<h3 class="simplex-process-heading">Solution Steps</h3>' : '') +
        result.steps.map((s, i) => renderTable(s, i, result.twoPhase)).join('');
      return;
    }

    resultMessage.className = 'result-placeholder result-success';
    resultMessage.textContent =
      'Simplex calculations completed. Review each iteration, pivot elimination, verification, graph, and the final optimal solution below.';

    const goalWord = model.goal === 'max' ? 'Maximize' : 'Minimize';
    const modelText = `
      <div class="simplex-model-summary">
        <h3>Model Summary</h3>
        <p>${goalWord} Z = ${expr(model.objective, names)}</p>
        <p><b>Subject to:</b></p>
        ${model.constraints.map((c, i) =>
          `<p>C${i + 1}: ${expr(c.a, names)} ${relText(c.relation)} ${c.b}</p>`).join('')}
        <p>${names.join(', ')} ≥ 0</p>
        ${model.goal === 'min'
          ? '<p class="simplex-help">Minimization is solved as a maximization of Z′ = −Z, so the Z′ row of the tableau holds −Z. The final answer is converted back to Z.</p>'
          : ''}
        ${result.twoPhase
          ? '<p class="simplex-help">This model has ≥ or = constraints, so artificial variables (a1, a2, …) are added. Phase I finds a feasible start (W = 0); Phase II then optimizes Z.</p>'
          : ''}
      </div>`;

    /* --- verification (exact) --- */
    const checks = model.constraints.map((c, i) => {
      const lhs = c.a.reduce((sum, a, j) => sum.add(a.mul(result.values[j])), ZERO);
      const k = lhs.cmp(c.b);
      const ok = c.relation === '<=' ? k <= 0 : c.relation === '>=' ? k >= 0 : k === 0;
      const substitution = c.a.map((a, j) => `(${a} × ${result.values[j]})`).join(' + ');
      return {
        ok,
        html: `
        <article class="verification-check ${ok ? 'verification-true' : 'verification-false'}">
          <h5>Check ${i + 1}: Constraint C${i + 1}</h5>
          <p class="verification-equation">${expr(c.a, names)} = ${substitution} = ${lhs}</p>
          <p>Compare: <b>${lhs} ${relText(c.relation)} ${c.b}</b></p>
          <p class="verification-status"><b>${ok ? 'TRUE ✓' : 'FALSE ✗'}</b> — ${ok ? 'This constraint is satisfied.' : 'This constraint is not satisfied.'}</p>
        </article>`
      };
    });

    const nonneg = result.values.map((v, i) => {
      const ok = v.sign() >= 0;
      return {
        ok,
        html: `
        <article class="verification-check ${ok ? 'verification-true' : 'verification-false'}">
          <h5>Check ${checks.length + i + 1}: Non-negativity of ${names[i]}</h5>
          <p>${names[i]} = ${v} ≥ 0</p>
          <p class="verification-status"><b>${ok ? 'TRUE ✓' : 'FALSE ✗'}</b> — ${ok ? 'The variable is non-negative.' : 'The variable is negative.'}</p>
        </article>`
      };
    });

    const terms = model.objective.map((c, j) => `(${c})(${result.values[j]})`).join(' + ');
    const products = model.objective.map((c, j) => c.mul(result.values[j]));
    const zOk = result.objectiveValue.cmp(result.tableauZ) === 0;
    const zCheck = {
      ok: zOk,
      html: `
        <article class="verification-check ${zOk ? 'verification-true' : 'verification-false'}">
          <h5>Check ${checks.length + nonneg.length + 1}: Objective value (to check Z)</h5>
          <p class="verification-equation">Z = ${expr(model.objective, names)} = ${terms} = ${products.join(' + ')} = ${result.objectiveValue}</p>
          <p>Compare with the tableau: <b>${result.objectiveValue} = ${result.tableauZ}</b></p>
          <p class="verification-status"><b>${zOk ? 'TRUE ✓' : 'FALSE ✗'}</b> — ${zOk ? 'Z agrees with the final tableau.' : 'Z does not agree with the final tableau.'}</p>
        </article>`
    };
    const all = [...checks, ...nonneg, zCheck];
    const allTrue = all.every((c) => c.ok);

    const startSolution = names.map((nm) => `${nm} = 0`).join(', ');

    resultDetails.innerHTML =
      modelText +
      `<section class="simplex-step">
          <h4>Step 1: Standard Form</h4>
          <p class="simplex-help">Write the objective as an equation equal to 0 and add a slack variable to each ≤ constraint${result.twoPhase ? ' (≥ constraints use a surplus variable e and an artificial variable a; = constraints use a)' : ''}.</p>
          <p class="current-solution">${result.standard.objective}</p>
          ${result.standard.rows.map((t) => `<p class="current-solution">${t}</p>`).join('')}
          <p class="current-solution">${names.join(', ')} ≥ 0</p>
        </section>
       <h3 class="simplex-process-heading">Step 2: Solution Steps (Iterations)</h3>
       <p class="simplex-help">The simplex method starts at the origin (${startSolution}) and moves from corner to corner until no negative entry is left in the objective row.</p>` +
      result.steps.map((s, i) => renderTable(s, i, result.twoPhase)).join('') +
      `<section class="simplex-step">
          <h4>Solution Verification — TRUE or FALSE</h4>
          <p>Substitute the final values into each original constraint. Every check is marked TRUE or FALSE.</p>
          ${all.map((c) => c.html).join('')}
          <div class="verification-summary ${allTrue ? 'verification-true' : 'verification-false'}">
            <b>OVERALL RESULT: ${allTrue ? 'TRUE ✓' : 'FALSE ✗'}</b>
            <p>${allTrue
              ? 'The final values satisfy all constraints and non-negativity conditions.'
              : 'At least one condition is not satisfied. Review the checks above.'}</p>
          </div>
        </section>` +
      renderGraph(model, result) +
      `<section class="final-optimal-solution">
          <h3>Optimal Solution</h3>
          <p class="final-objective">${model.goal === 'max' ? 'Maximum' : 'Minimum'} Z = ${result.objectiveValue}</p>
          ${result.values.map((v, i) => `<p><b>${names[i]} = ${v}</b></p>`).join('')}
          <p class="final-status">${allTrue ? 'Verified feasible optimal solution' : 'Computed optimum — review the FALSE verification checks above'}</p>
        </section>`;
  }

  /* =====================================================================
   * STYLES FOR THE GENERATED RESULTS
   * ===================================================================== */
  function injectSolverStyles() {
    if ($('simplexSolverStyles')) return;
    const style = document.createElement('style');
    style.id = 'simplexSolverStyles';
    style.textContent = `
      .simplex-step, .simplex-model-summary { margin: 22px 0; padding: 16px; border: 1px solid #dce5f2; border-radius: 12px; background: #fff; box-shadow: 0 3px 12px rgba(31,55,90,.06); }
      .simplex-step h4, .simplex-model-summary h3, .simplex-process-heading { margin: 0 0 12px; color: #3159c9; font-size: 1.05rem; }
      .simplex-table-wrap { overflow-x: auto; max-width: 100%; margin: 12px 0; border-radius: 8px; }
      .simplex-table { border-collapse: collapse; width: 100%; min-width: max-content; font-size: 13px; font-variant-numeric: tabular-nums; }
      .simplex-table th, .simplex-table td { border: 1px solid #d7dfeb; padding: 9px 11px; text-align: center; white-space: nowrap; position: relative; }
      .simplex-table thead th { background: #3159c9; color: #fff; }
      .simplex-table thead th.pivot-column { background: #e8a928 !important; color: #182235; box-shadow: inset 0 -4px 0 #a86a00; }
      .simplex-table small { display: block; font-size: 9px; font-weight: 600; }
      .simplex-table thead small { color: #5a3a00; }
      .simplex-table tbody tr.selected-pivot-row > th { background: #bce8cc !important; color: #17452b; font-weight: 900; box-shadow: inset 5px 0 0 #16834d; }
      .simplex-table tbody tr.selected-pivot-row > th small { color: #17452b; }
      .simplex-table tbody tr.selected-pivot-row > td { background: #e5f7eb !important; }
      .simplex-table tbody tr.selected-pivot-row > td.pivot-col-cell { background: #ffe7a3 !important; }
      .simplex-table tbody tr.selected-pivot-row > td.pivot-cell { background: #ffd66b !important; }
      .simplex-table tbody th { background: #edf3ff; color: #253b65; }
      .simplex-table .z-row td, .simplex-table .z-row th { background: #f1f5ff; font-weight: 700; }
      .simplex-table .rhs-cell { font-weight: 700; background: #f8fafc; }
      .simplex-table .ratio-cell { background: #fffaf0; font-weight: 600; }
      .simplex-table tbody tr.selected-pivot-row > td.ratio-min { background: #bce8cc !important; font-weight: 900; }
      .simplex-table .pivot-col-cell { background: #fff8dc; }
      .simplex-table .pivot-row-cell { background: #eefaf2; }
      .simplex-table .pivot-cell { background: #ffd66b !important; color: #182235; font-weight: 900; outline: 3px solid #e39a00; outline-offset: -3px; min-width: 76px; }
      .pivot-tag { display: block; font-size: 9px; letter-spacing: .08em; color: #7a4a00; font-weight: 900; }
      .simplex-help { font-size: .92rem; line-height: 1.6; color: #596579; margin: 10px 0 0; }
      .current-solution { margin: 10px 0 0; padding: 10px 13px; background: #f4f7fd; border-left: 4px solid #3159c9; border-radius: 8px; font-size: .93rem; line-height: 1.6; overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }
      .pivot-info, .ratio-panel { margin-top: 12px; padding: 13px 15px; border-radius: 9px; background: #edf6ff; border-left: 4px solid #4098d7; line-height: 1.55; }
      .pivot-info p { margin: 5px 0; }
      .ratio-panel { background: #fff8e8; border-left-color: #e5a72e; }
      .ratio-grid { display: flex; flex-wrap: wrap; gap: 8px 22px; margin-top: 7px; font-variant-numeric: tabular-nums; }
      .ratio-chosen { color: #17633a; font-weight: 800; }
      .pivot-elimination { margin-top: 12px; padding: 13px 15px; background: #fff8e8; border-left: 4px solid #e5a72e; border-radius: 9px; line-height: 1.6; }
      .pivot-elimination h5 { margin: 0 0 8px; color: #8a5a00; font-size: 1rem; }
      .elim-text { margin: 0 0 10px; font-size: .92rem; }
      .elim-wrap { overflow-x: auto; max-width: 100%; border-radius: 8px; }
      .elim-table { border-collapse: collapse; width: 100%; min-width: max-content; background: #fff; font-size: 13px; font-variant-numeric: tabular-nums; }
      .elim-table th { background: #3159c9; color: #fff; border: 1px solid #c9d5ea; padding: 9px 12px; text-align: center; font-weight: 700; white-space: nowrap; }
      .elim-table th small { display: block; font-size: 10px; font-weight: 500; color: #dfe8ff; }
      .elim-table td { border: 1px solid #e3e9f3; padding: 8px 12px; text-align: center; white-space: nowrap; }
      .elim-table td.elim-col { font-weight: 800; background: #edf3ff; color: #253b65; }
      .result-success { border-left: 4px solid #20a365; padding: 14px; background: #effaf3; border-radius: 8px; }
      .result-error { border-left: 4px solid #d64b4b; padding: 14px; background: #fff2f2; border-radius: 8px; }
      .simplex-model-summary p { margin: 6px 0; }
      .simplex-process-heading { margin-top: 24px; }
      .verification-check { margin: 12px 0; padding: 13px 15px; border: 1px solid #dce5eb; border-left: 5px solid #16834d; border-radius: 9px; background: #f8fffa; }
      .verification-check h5 { margin: 0 0 8px; font-size: 1rem; color: #26384d; }
      .verification-equation { overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }
      .verification-status { margin: 8px 0 0; font-weight: 700; }
      .verification-true { border-left-color: #16834d; background: #effaf3; color: #176b43; }
      .verification-false { border-left-color: #c62828; background: #fff1f1; color: #a51f1f; }
      .verification-summary { margin-top: 16px; padding: 16px; border: 1px solid currentColor; border-radius: 10px; font-size: 1.02rem; }
      .verification-summary p { margin: 7px 0 0; font-weight: 400; }

      /* GRAPH */
      .graph-wrap { width: 100%; overflow-x: auto; }
      .graph-wrap svg { display: block; width: 100%; min-width: 520px; height: auto; background: #fff; border: 1px solid #dce5f2; border-radius: 9px; font-family: Inter, system-ui, "Segoe UI", sans-serif; }
      .graph-plot { fill: #fbfdff; }
      .graph-grid { stroke: #e4eaf2; stroke-width: 1; }
      .graph-axis { stroke: #34445f; stroke-width: 2; }
      .graph-tick { font-size: 12px; fill: #46546c; }
      .graph-axis-title { font-size: 15px; font-style: italic; font-weight: 700; fill: #17233b; }
      .constraint-line { stroke: #3159c9; stroke-width: 2.5; stroke-linecap: round; }
      .objective-line { stroke: #b4681a; stroke-width: 2; stroke-dasharray: 7 5; }
      .graph-label { font-size: 13px; font-weight: 700; fill: #2449a3; paint-order: stroke; stroke: #fff; stroke-width: 4px; stroke-linejoin: round; }
      .feasible-region { fill: #53b77a; fill-opacity: .28; stroke: #27945a; stroke-width: 1.5; }
      .corner-point { fill: #fff; stroke: #27945a; stroke-width: 2.5; }
      .corner-label { font-size: 11.5px; fill: #1f5b3b; paint-order: stroke; stroke: #fff; stroke-width: 4px; stroke-linejoin: round; }
      .optimal-point { fill: #e5a72e; stroke: #7a4a00; stroke-width: 2.5; }
      .optimal-label { font-size: 13px; font-weight: 800; fill: #7a4a00; paint-order: stroke; stroke: #fff; stroke-width: 4px; stroke-linejoin: round; }
      .graph-constraints { list-style: none; margin: 12px 0 0; padding: 0; display: flex; flex-wrap: wrap; gap: 6px 18px; font-variant-numeric: tabular-nums; }
      .graph-legend { font-size: .9rem; color: #596579; }

      /* FINAL OPTIMAL SOLUTION */
      .final-optimal-solution { margin: 24px 0 4px; padding: 22px; border: 3px solid #d7a83e; border-radius: 12px; background: #fffaf0; color: #17233b; text-align: center; box-shadow: 0 5px 16px rgba(31,55,90,.08); }
      .final-optimal-solution h3 { margin: 0 0 8px; color: #071b49; font-size: 1.35rem; }
      .final-objective { font-size: 1.4rem; font-weight: bold; color: #102c65 !important; }
      .final-optimal-solution p { margin: 5px 0; }
      .final-status { font-size: .9rem; color: #596579; margin-top: 12px !important; }

      @media (max-width: 600px) {
        .simplex-step { padding: 11px; margin: 14px 0; }
        .simplex-table, .elim-table { font-size: 12px; }
        .simplex-table th, .simplex-table td { padding: 7px 8px; }
        .pivot-info, .ratio-panel { font-size: .9rem; }
      }`;
    document.head.appendChild(style);
  }

  /* =====================================================================
   * BUTTONS AND EVENTS
   * ===================================================================== */
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    try {
      injectSolverStyles();
      const model = readModel();
      resultMessage.className = 'result-placeholder';
      resultMessage.textContent = 'Calculating simplex iterations…';
      showResult(model, solve(model));
    } catch (error) {
      resultMessage.className = 'result-placeholder result-error';
      resultMessage.textContent = error.message;
      resultDetails.innerHTML = '';
    }
  });

  $('addConstraint')?.addEventListener('click', () => addConstraint());

  constraintsBox.addEventListener('click', (event) => {
    const button = event.target.closest('.remove-constraint');
    if (!button) return;
    if (constraintsBox.querySelectorAll('.constraint-row').length <= 1) {
      resultMessage.className = 'result-placeholder result-error';
      resultMessage.textContent = 'At least one constraint is required.';
      return;
    }
    button.closest('.constraint-row').remove();
  });

  $('resetSolver')?.addEventListener('click', () => {
    $('goal').value = 'max';
    objectiveInput.value = '1.5, 1.2';
    constraintsBox.innerHTML = '';
    addConstraint({ a: '2, 3', relation: '<=', b: 24 });
    addConstraint({ a: '6, 3', relation: '<=', b: 48 });
    resultMessage.className = 'result-placeholder';
    resultMessage.innerHTML = 'Enter your LP model, then select <b>Solve LP Model</b>. The solution and simplex steps will appear here.';
    resultDetails.innerHTML = '';
  });

  // Shareable URL (stores the text exactly as typed).
  $('shareModel')?.addEventListener('click', async () => {
    try {
      const { raw } = readModel();
      const url = `${location.origin}${location.pathname}?model=${encodeURIComponent(JSON.stringify(raw))}`;
      await navigator.clipboard.writeText(url);
      $('shareStatus').textContent = 'Shareable model URL copied.';
    } catch (error) {
      $('shareStatus').textContent = error.message;
    }
  });

  // Load a model from a share URL (new text format and old array format).
  try {
    const encoded = new URLSearchParams(location.search).get('model');
    if (encoded) {
      const model = JSON.parse(encoded);
      const text = (v) => (Array.isArray(v) ? v.join(', ') : String(v));
      if (model.objective !== undefined && Array.isArray(model.constraints)) {
        $('goal').value = model.goal === 'min' ? 'min' : 'max';
        objectiveInput.value = text(model.objective);
        constraintsBox.innerHTML = '';
        model.constraints.forEach((c) => addConstraint({ a: text(c.a), relation: c.relation, b: c.b }));
      }
    }
  } catch (_) {
    // Ignore an invalid or edited URL parameter.
  }
})();
