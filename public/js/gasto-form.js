/**
 * The one gasto form, shared by /gastos (Admin → Pago de un Gasto) and /reporte → Gastos → Nuevo detallado.
 * Both ask for the same fields, run the same checks and send the same body to /api/gastos/create, so a gasto
 * is filed the same way whichever page it came from. Each page draws its own inputs; everything else is here.
 *
 * pagado_por has no default: whoever enters the gasto picks who paid it.
 *   a partner's name - that partner paid out of pocket, whoever is signed in. The gasto goes under their name and
 *                      counts against their Hub balance. The list comes from /api/gastos/socios.
 *   'empresa'        - the company paid (bank, card). It goes under 'admin', as /reporte always filed it.
 */
(function () {
  const PROPIEDADES = [
    { value: 'usera', label: 'Usera' },
    { value: 'hortaleza', label: 'Hortaleza' },
    { value: 'Corporate', label: 'Corporate' },
  ];

  const EMPRESA = { value: 'empresa', label: 'La empresa', hint: 'Banco o tarjeta de MCF: no toca el saldo de nadie.' };

  const capitalize = s => String(s).charAt(0).toUpperCase() + String(s).slice(1);

  /** The choices under "¿Quién lo pagó?": every partner, then the company. `me` is marked, never preselected. */
  function pagadoPorOptions(socios, me) {
    return [
      ...socios.map(name => ({
        value: name,
        label: capitalize(name) + (name === me ? ' (tú)' : ''),
        hint: 'De su bolsillo: cuenta en su saldo de Hub.',
      })),
      EMPRESA,
    ];
  }

  const today = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };

  /** A new, empty gasto. Both forms start from this. */
  function blank() {
    return {
      propiedad: 'usera', concepto_mcf: '',
      cuenta: null, categoria: null, tooltip: null, no_match: false,
      razon_social: '', nif_proveedor: '', concepto_proveedor: '', num_factura: '',
      importe_total: '', importe_iva: '', importe_irpf: '',
      fecha: today(), is_fiscal: true, es_inversion: false, currency: 'EUR',
      pagado_por: '',
      file: null, file_name: '',
    };
  }

  /** What is wrong with a new gasto, or null. */
  function validate(m) {
    if (!m.concepto_mcf || !m.propiedad) return 'Concepto y propiedad son requeridos.';
    if (!parseFloat(m.importe_total)) return 'Importe requerido.';
    if (!m.pagado_por) return 'Indica quién lo pagó: un socio de su bolsillo, o la empresa.';
    return null;
  }

  /** The body for /api/gastos/create. `extra` is for fields only /reporte offers, like a loan payment. */
  function payload(m, extra = {}) {
    return {
      pagado_por: m.pagado_por,
      propiedad: m.propiedad,
      concepto_mcf: m.concepto_mcf,
      cuenta: m.cuenta || null,
      concepto_proveedor: m.concepto_proveedor || null,
      razon_social: m.razon_social || null,
      nif_proveedor: m.nif_proveedor || null,
      num_factura: m.num_factura || null,
      importe_total: parseFloat(m.importe_total) || 0,
      importe_iva: parseFloat(m.importe_iva) || 0,
      importe_irpf: parseFloat(m.importe_irpf) || 0,
      currency: m.currency || 'EUR',
      is_fiscal: !!m.is_fiscal,
      es_inversion: m.es_inversion ? 'Si' : 'No',
      fecha: m.fecha,
      file: m.file ? { name: m.file_name, type: m.file.type, content: m.file.content } : null,
      ...extra,
    };
  }

  /** Checks and saves a new gasto. Throws with a message to show. */
  async function create(m, extra) {
    const problem = validate(m);
    if (problem) throw new Error(problem);
    const r = await fetch('/api/gastos/create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload(m, extra)),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || 'HTTP ' + r.status);
    return data;
  }

  /** How a saved row reads under "Pagado por". */
  function pagadoPorLabel(mcfUser) {
    if (!mcfUser) return '—';
    if (mcfUser === 'admin') return 'La empresa';
    if (mcfUser === 'bank-import') return 'La empresa (banco)';
    return `${mcfUser}, de su bolsillo`;
  }

  // ---- Lookups ---------------------------------------------------------------

  function canonical(propiedad) {
    const raw = String(propiedad || '').trim();
    const s = raw.toLowerCase();
    if (/\(001\)|^usera$/.test(s)) return '(001) Usera';
    if (/\(002\)|^hortaleza$/.test(s)) return '(002) Hortaleza';
    if (/\(003\)|monterrey/.test(s)) return '(003) Monterrey';
    if (/\(004\)|cdmx/.test(s)) return '(004) CDMX';
    if (/corporate/.test(s)) return 'Corporate';
    return raw;
  }

  /** The partners who can have paid a gasto, or null if the list can't be read. */
  async function loadSocios() {
    try {
      const r = await fetch('/api/gastos/socios');
      if (!r.ok) return null;
      return (await r.json()).socios || [];
    } catch { return null; }
  }

  /** catalogo_cuentas: { by_propiedad, all_descs }, empty if it can't be read. */
  async function loadCatalog() {
    try {
      const r = await fetch('/api/gastos/catalog');
      if (!r.ok) return { by_propiedad: {}, all_descs: [] };
      const data = await r.json();
      return { by_propiedad: data.by_propiedad || {}, all_descs: data.all_descs || [] };
    } catch {
      return { by_propiedad: {}, all_descs: [] };
    }
  }

  function conceptosFor(catalog, propiedad) {
    return (catalog.by_propiedad[canonical(propiedad)] || []).map(e => e.desc);
  }

  /** The cuenta for a concepto at a propiedad: { cuenta, categoria_gastos_mcf, tooltip }, or null if there is none. */
  async function resolveCuenta(conceptoMcf, propiedad) {
    const qs = new URLSearchParams({ concepto_mcf: conceptoMcf, propiedad });
    const r = await fetch(`/api/gastos/resolve-cuenta?${qs}`);
    if (r.status === 404) return null;
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  }

  async function loadProveedores(cuenta) {
    try {
      const r = await fetch(`/api/gastos/proveedores?${new URLSearchParams({ cuenta })}`);
      if (!r.ok) return [];
      return (await r.json()).pairs || [];
    } catch { return []; }
  }

  async function loadSuggestions(cuenta, field) {
    try {
      const r = await fetch(`/api/gastos/suggest?${new URLSearchParams({ cuenta, field, limit: '5' })}`);
      if (!r.ok) return [];
      return (await r.json()).suggestions || [];
    } catch { return []; }
  }

  /** Recent suppliers for the cuenta, most recent first, each with its NIF when there is one. */
  function razonChips(proveedores) {
    const seen = new Set();
    const out = [];
    for (const p of proveedores) {
      if (!p.razon_social || seen.has(p.razon_social)) continue;
      seen.add(p.razon_social);
      out.push({ razon_social: p.razon_social, nif_proveedor: p.nif_proveedor });
      if (out.length >= 6) break;
    }
    return out;
  }

  /** NIFs: only the chosen supplier's when one is chosen, otherwise the most recent for the cuenta. */
  function nifChips(proveedores, razonSocial) {
    const chosen = String(razonSocial || '').trim();
    const seen = new Set();
    const out = [];
    for (const p of proveedores) {
      if (!p.nif_proveedor || (chosen && p.razon_social !== chosen) || seen.has(p.nif_proveedor)) continue;
      seen.add(p.nif_proveedor);
      out.push({ nif_proveedor: p.nif_proveedor, razon_social: p.razon_social });
      if (out.length >= 6) break;
    }
    return out;
  }

  /** The supplier's NIF when it has exactly one, to fill in on picking it. */
  function onlyNifOf(proveedores, razonSocial) {
    const nifs = new Set(proveedores.filter(p => p.razon_social === razonSocial && p.nif_proveedor).map(p => p.nif_proveedor));
    return nifs.size === 1 ? [...nifs][0] : null;
  }

  /** A picked file as create expects it: { type, content } in base64. */
  function readFile(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const s = String(reader.result || '');
        resolve({ type: file.type, content: s.slice(s.indexOf(',') + 1) });
      };
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
  }

  window.MCFGasto = {
    PROPIEDADES, EMPRESA, pagadoPorOptions, loadSocios,
    blank, validate, payload, create, pagadoPorLabel,
    canonical, loadCatalog, conceptosFor, resolveCuenta, loadProveedores, loadSuggestions,
    razonChips, nifChips, onlyNifOf, readFile,
  };
})();
