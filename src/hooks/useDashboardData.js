import { useState, useEffect, useMemo } from 'react';
import { db } from '../firebase';
import { 
  collection, addDoc, onSnapshot, deleteDoc, doc, setDoc, getDoc, updateDoc
} from "firebase/firestore";
import { toast } from 'sonner';
import { FileText, TrendingUp, Clock } from 'lucide-react';
import { labelKey, groupByLabel } from '../lib/labels';
import { isoToFrench } from '../lib/frenchDate';

// Audit fix phase 1 (copy only, display-time only): a work report is
// "blank" when it carries no usable content at all — no reference,
// type, nature, address, material, estimation or detail flag. Only a
// date and/or GPS coordinates may be present (e.g. the 2026-11-24 row
// that sits at the top of the lists). Blank reports are HIDDEN from
// every list and aggregation, never deleted: the record stays in
// Firestore and Michael decides its fate. The hidden ones are exposed
// as hiddenBlankReports so the UI can say what was hidden.
const WORK_REPORT_FLAG_FIELDS = [
  'fuite_can', 'fuite_bra',
  'mat_ac', 'mat_fg', 'mat_fd', 'mat_pe', 'mat_pvc',
  'type_casse', 'type_fissure', 'type_joint', 'type_presse', 'type_autre',
  'debit_fai', 'debit_moy', 'debit_for',
  'vis_oui', 'vis_non', 'vis_aff', 'vis_autre',
  'org_ter', 'org_mau', 'org_cor', 'org_autre',
];

export function isBlankWorkReport(item) {
  if (!item) return true;
  const textFields = ['reference', 'type', 'nature', 'adresse', 'material', 'estimation', 'mat2'];
  if (textFields.some((f) => String(item[f] ?? '').trim() !== '')) return false;
  const md = item.materialsData;
  if (md) {
    if (String(md.main ?? '').trim() !== '') return false;
    if (Array.isArray(md.items) && md.items.some((i) => String(i?.article ?? '').trim() !== '')) return false;
  }
  if (WORK_REPORT_FLAG_FIELDS.some((f) => !!item[f])) return false;
  return true;
}

export const formatMaterialsData = (data) => {
  if (!data || (!data.main && (!data.items || data.items.length === 0))) return '';
  const parts = [];
  if (data.main) parts.push(data.main);
  
  if (data.items && data.items.length > 0) {
    const itemsStr = data.items.filter(i => i.article).map(i => {
      const dn = i.dn === 'Autre' ? i.customDn : i.dn;
      const dnStr = dn ? ` DN ${dn}` : '';
      const unit = ['Tuyau'].includes(i.article) ? 'ml' : 'u';
      const qtyStr = i.qty ? ` (${i.qty}${unit})` : '';
      return `${i.article}${dnStr}${qtyStr}`;
    }).join(' + ');
    if (itemsStr) parts.push(`[${itemsStr}]`);
  }
  return parts.join(' ');
};

export const useDashboardData = (user) => {
  const [dataList, setDataList] = useState([]);
  const [formData, setFormData] = useState({ 
    date: '', reference: '', type: '', material: '', nature: '',
    materialsData: { main: '', items: [] },
    adresse: '', x: '', y: '', mapType: 'Normal', estimation: '', mat2: '',
    fuite_can: false, fuite_bra: false,
    mat_ac: false, mat_fg: false, mat_fd: false, mat_pe: false, mat_pvc: false,
    type_casse: false, type_fissure: false, type_joint: false, type_presse: false, type_autre: false,
    debit_fai: false, debit_moy: false, debit_for: false,
    vis_oui: false, vis_non: false, vis_aff: false, vis_autre: false,
    org_ter: false, org_mau: false, org_cor: false, org_autre: false
  });
  const [selectedMonth, setSelectedMonth] = useState('Tous');
  const [searchTerm, setSearchTerm] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [currentPage, setCurrentPage] = useState(1);
  // Blank reports hidden from every list/aggregation (see
  // isBlankWorkReport above). Kept here only so the UI can report
  // what was hidden; the records themselves are untouched.
  const [hiddenBlankReports, setHiddenBlankReports] = useState([]);
  const [typeOptions, setTypeOptions] = useState(['RNVL', 'Fuite', 'FUITE SPECIALE']);
  const [natureOptions, setNatureOptions] = useState(['faience', 'revsol', 'beton', 'C.D', 'T.N', 'lamozik']);
  
  const ITEMS_PER_PAGE = 20;

  // Security fix (copy, 2026-10-28): the orphan-migration effect that used
  // to live here was REMOVED. It fetched every workReport and silently
  // assigned any document without a userId to whoever happened to sign in
  // first, which is a data-ownership flaw, not a migration. Documents
  // without a userId are now simply not shown by the per-user queries;
  // assigning them to an owner is a deliberate one-time action in the
  // Firebase console, not something the app does on load.

  // 2. Load Settings (Options)
  useEffect(() => {
    const loadOptions = async () => {
      const docRef = doc(db, "appSettings", "options");
      const docSnap = await getDoc(docRef);
      if (docSnap.exists()) {
        const data = docSnap.data();
        if (data.typeOptions) setTypeOptions(data.typeOptions);
        if (data.natureOptions) setNatureOptions(data.natureOptions);
      }
    };
    loadOptions();
  }, []);

  const saveOptions = async (newTypeOptions, newNatureOptions) => {
    try {
      await setDoc(doc(db, "appSettings", "options"), {
        typeOptions: newTypeOptions || typeOptions,
        natureOptions: newNatureOptions || natureOptions
      });
    } catch (err) {
      console.error("Error saving options:", err);
    }
  };

  const handleAddOption = (category) => {
    const newOption = prompt(`Entrez une nouvelle option pour ${category === 'type' ? 'le Type' : 'la Nature'}:`);
    if (newOption && newOption.trim()) {
      if (category === 'type') {
        const updated = [...typeOptions, newOption.trim()];
        setTypeOptions(updated);
        saveOptions(updated, natureOptions);
      } else {
        const updated = [...natureOptions, newOption.trim()];
        setNatureOptions(updated);
        saveOptions(typeOptions, updated);
      }
      toast.success(`Option "${newOption}" ajoutée à ${category}`);
    }
  };

  const handleRemoveOption = (category, optToRemove) => {
    if (category === 'type') {
      const updated = typeOptions.filter(o => o !== optToRemove);
      setTypeOptions(updated);
      saveOptions(updated, natureOptions);
    } else {
      const updated = natureOptions.filter(o => o !== optToRemove);
      setNatureOptions(updated);
      saveOptions(typeOptions, updated);
    }
    toast.success(`Option "${optToRemove}" supprimée de ${category}`);
  };

  // 3. Load Reports (Multi-Tenant)
  useEffect(() => {
    if (!user) return;
    
    // MULTI-TENANT QUERY: documents WITH a userId are restricted to their
    // owner; legacy documents without a userId are shown to every
    // signed-in employee (2026-10-29, on Michael's decision). No
    // server-side userId filter, so legacy documents load too.
    // Note: If you add orderBy("date", "desc") here, Firestore will require a composite index.
    // To avoid forcing the user to build an index, we fetch and sort in JavaScript for now.
    const unsubscribe = onSnapshot(collection(db, "workReports"), (snapshot) => {
      let reports = snapshot.docs.map(doc => ({ ...doc.data(), id: doc.id }))
        .filter((d) => !d.userId || d.userId === user.uid);
      // Audit fix phase 1: hide blank reports (no usable content) from
      // every list and aggregation. Nothing is deleted.
      const hidden = reports.filter(isBlankWorkReport);
      reports = reports.filter((d) => !isBlankWorkReport(d));
      setHiddenBlankReports(hidden.map((d) => ({ id: d.id, date: d.date || '', reference: String(d.reference ?? '').trim() })));
      // Client-side sort to avoid composite index requirements
      reports.sort((a, b) => new Date(b.date) - new Date(a.date));
      setDataList(reports);
    });
    
    return () => unsubscribe();
  }, [user]);

  // 4. Pagination & Filters
  useEffect(() => {
    setCurrentPage(1);
  }, [selectedMonth, searchTerm]);

  const filteredList = useMemo(() => {
    let list = dataList;
    if (selectedMonth !== 'Tous') {
      list = list.filter(item => 
        new Date(item.date).toLocaleString('fr-FR', { month: 'long', year: 'numeric' }) === selectedMonth
      );
    }
    if (searchTerm) {
      const term = searchTerm.toLowerCase();
      list = list.filter(item => 
        item.reference?.toLowerCase().includes(term) ||
        item.type?.toLowerCase().includes(term) ||
        item.nature?.toLowerCase().includes(term)
      );
    }
    return list;
  }, [dataList, selectedMonth, searchTerm]);

  const paginatedList = useMemo(() => {
    const start = (currentPage - 1) * ITEMS_PER_PAGE;
    return filteredList.slice(start, start + ITEMS_PER_PAGE);
  }, [filteredList, currentPage]);

  const totalPages = Math.ceil(filteredList.length / ITEMS_PER_PAGE);

  // 5. Derived Stats
  const stats = useMemo(() => {
    const total = dataList.length;
    
    // Audit fix phase 1: type counts use the shared label key, so
    // "FUITE " (trailing space), "Fuite" and "FUITE" count as one type.
    // The previous local normalize() stripped accents but kept
    // whitespace, so trailing-space variants were undercounted.
    const normalize = (str) => labelKey(str);

    const getCount = (type) => {
      const target = normalize(type);
      return dataList.filter(i => normalize(i.type) === target).length;
    };
    
    const totalRNVL = getCount('RNVL');
    const totalFUITE = getCount('FUITE');
    const totalFUITESP = getCount('FUITE SPECIALE');

    const thisMonthData = dataList.filter(item => {
      const date = new Date(item.date);
      const now = new Date();
      return date.getMonth() === now.getMonth() && date.getFullYear() === now.getFullYear();
    });

    const getMonthCount = (type) => {
      const target = normalize(type);
      return thisMonthData.filter(i => normalize(i.type) === target).length;
    };

    const thisMonth = thisMonthData.length;
    const monthRNVL = getMonthCount('RNVL');
    const monthFUITE = getMonthCount('FUITE');
    const monthFUITESP = getMonthCount('FUITE SPECIALE');

    const lastEntry = dataList[0]?.date ? isoToFrench(dataList[0].date) : 'N/A';

    // Audit fix phase 4: "Ce Mois" counts the CURRENT calendar month,
    // so it reads 0 whenever the latest data is older than this month
    // (data stops in July 2026, so November 2026 is 0 — correct, but
    // unexplained). The label now names the month it covers, and a
    // hint says so plainly when it is 0. The filter is unchanged and
    // no data is invented.
    const currentMonth = new Date();
    const monthLabel = currentMonth.toLocaleString('fr-FR', { month: 'long', year: 'numeric' });

    return [
      {
        label: 'Total des Rapports',
        value: total,
        icon: FileText,
        color: 'text-blue-600',
        breakdown: { RNVL: totalRNVL, FUITE: totalFUITE, 'F. SP': totalFUITESP }
      },
      {
        label: `Ce mois-ci — ${monthLabel}`,
        value: thisMonth,
        icon: TrendingUp,
        color: 'text-accent',
        breakdown: { RNVL: monthRNVL, FUITE: monthFUITE, 'F. SP': monthFUITESP },
        hint: thisMonth === 0 ? 'Aucune intervention ce mois-ci' : undefined
      },
      { label: 'Dernière Entrée', value: lastEntry, icon: Clock, color: 'text-slate-400' },
    ];
  }, [dataList]);

  // Audit fix phase 1: the donut groups natures with the shared label
  // key, so "beton" / "Beton" / "Betn" are one "Béton" slice and a
  // blank nature shows as "Non renseigné" instead of an empty slice.
  const chartData = useMemo(() => groupByLabel(dataList, (item) => item.nature), [dataList]);

  const months = ['Tous', ...new Set(dataList.map(item => new Date(item.date).toLocaleString('fr-FR', { month: 'long', year: 'numeric' })))];

  // 6. Action Handlers
  const handleChange = (e) => {
    const { name, value, type, checked } = e.target;
    const newValue = type === 'checkbox' ? checked : value;
    
    setFormData(prev => {
      const next = { ...prev, [name]: newValue };
      
      if (name === 'type') {
        const t = value.toUpperCase();
        if (t === 'FUITE') {
          next.fuite_bra = true;
          next.fuite_can = false;
        } else if (t === 'FUITE SPECIALE') {
          next.fuite_can = true;
          next.fuite_bra = false;
        } else {
          next.fuite_bra = false;
          next.fuite_can = false;
        }
      }
      return next;
    });
  };


  const handleAdd = async (e) => {
    e.preventDefault();
    if(!formData.date) {
      toast.error("Veuillez sélectionner une date");
      return;
    }
    if (!user) {
      toast.error("Vous devez être connecté");
      return;
    }

    setIsSubmitting(true);
    try {
      if (editingId) {
        await updateDoc(doc(db, "workReports", editingId), {
          ...formData
        });
        toast.success("Rapport mis à jour avec succès");
        setEditingId(null);
      } else {
        await addDoc(collection(db, "workReports"), {
          ...formData,
          userId: user.uid
        });
        toast.success("Rapport ajouté avec succès");
      }
      setFormData({ 
        date: '', reference: '', type: '', material: '', nature: '',
        materialsData: { main: '', items: [] },
        adresse: '', x: '', y: '', mapType: 'Normal', estimation: '', mat2: '',
        fuite_can: false, fuite_bra: false,
        mat_ac: false, mat_fg: false, mat_fd: false, mat_pe: false, mat_pvc: false,
        type_casse: false, type_fissure: false, type_joint: false, type_presse: false, type_autre: false,
        debit_fai: false, debit_moy: false, debit_for: false,
        vis_oui: false, vis_non: false, vis_aff: false, vis_autre: false,
        org_ter: false, org_mau: false, org_cor: false, org_autre: false
      });
    } catch (e) { 
      console.error("Error: ", e); 
      toast.error(editingId ? "Échec de la mise à jour" : "Échec de l'ajout du rapport");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleEdit = (item) => {
    setEditingId(item.id);
    let md = item.materialsData;
    if (!md) {
       // fallback for old records
       md = { main: item.material || '', items: [] };
    }
    
    setFormData({ 
      date: item.date || '',
      reference: item.reference || '',
      type: item.type || '',
      material: item.material || '',
      materialsData: md,
      nature: item.nature || '',
      adresse: item.adresse || '', x: item.x || '', y: item.y || '', mapType: item.mapType || 'Normal', estimation: item.estimation || '', mat2: item.mat2 || '',
      fuite_can: item.fuite_can || false, fuite_bra: item.fuite_bra || false,
      mat_ac: item.mat_ac || false, mat_fg: item.mat_fg || false, mat_fd: item.mat_fd || false, mat_pe: item.mat_pe || false, mat_pvc: item.mat_pvc || false,
      type_casse: item.type_casse || false, type_fissure: item.type_fissure || false, type_joint: item.type_joint || false, type_presse: item.type_presse || false, type_autre: item.type_autre || false,
      debit_fai: item.debit_fai || false, debit_moy: item.debit_moy || false, debit_for: item.debit_for || false,
      vis_oui: item.vis_oui || false, vis_non: item.vis_non || false, vis_aff: item.vis_aff || false, vis_autre: item.vis_autre || false,
      org_ter: item.org_ter || false, org_mau: item.org_mau || false, org_cor: item.org_cor || false, org_autre: item.org_autre || false
    });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleCancelEdit = () => {
    setEditingId(null);
    setFormData({ 
      date: '', reference: '', type: '', material: '', nature: '',
      materialsData: { main: '', items: [] },
      adresse: '', x: '', y: '', mapType: 'Normal', estimation: '', mat2: '',
      fuite_can: false, fuite_bra: false,
      mat_ac: false, mat_fg: false, mat_fd: false, mat_pe: false, mat_pvc: false,
      type_casse: false, type_fissure: false, type_joint: false, type_presse: false, type_autre: false,
      debit_fai: false, debit_moy: false, debit_for: false,
      vis_oui: false, vis_non: false, vis_aff: false, vis_autre: false,
      org_ter: false, org_mau: false, org_cor: false, org_autre: false
    });
  };

  const handleDelete = async (id) => {
    try {
      await deleteDoc(doc(db, "workReports", id));
      toast.success("Rapport supprimé");
    } catch (e) {
      console.error("Delete error:", e);
      toast.error("Échec de la suppression");
    }
  };

  return {
    // State
    dataList, formData, setFormData, selectedMonth, searchTerm, isSubmitting, currentPage,
    typeOptions, natureOptions, editingId, hiddenBlankReports,
    // Derived
    filteredList, paginatedList, totalPages, stats, chartData, months, ITEMS_PER_PAGE,
    // Setters
    setSelectedMonth, setSearchTerm, setCurrentPage,
    // Actions
    handleChange, handleAdd, handleDelete, handleAddOption, handleRemoveOption, handleEdit, handleCancelEdit
  };
};
