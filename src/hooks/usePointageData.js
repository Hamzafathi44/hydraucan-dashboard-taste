import { useState, useEffect, useMemo } from 'react';
import { db } from '../firebase';
import {
  collection, addDoc, onSnapshot, updateDoc, doc, deleteDoc, writeBatch
} from "firebase/firestore";
import { toast } from 'sonner';

// Audit fix phase 1 (copy only, display-time only): the hours shown
// for a pointage row must NOT blindly trust the stored `totalHours`.
// That field produced the impossible values in the audit:
// - Timer sessions left running for months: checkout writes
//   (now - lastUnpausedAt) with no cap, so a session started
//   19/06 and stopped ~02/11 stores ~3264h. The arithmetic is
//   "correct" for a 136-day session; the value is absurd as worked
//   hours, so it is flagged invalid instead of displayed.
// - Manual logs store a user-typed hours value while their
//   checkIn/checkOut are fixed 08:00/16:00 fillers. There is no
//   AM/PM or date+time parsing bug: the typed value IS the data, so
//   for manual rows the stored value is displayed (and only flagged
//   when it is <= 0 or > 24h). Recording real start/end times for
//   manual logs needs Michael's decision — it is a form change, not
//   a display fix.
// Rule: a sane stored value (0 < h <= 24) wins — it is the
// pause-adjusted checkout total, or a human correction made with the
// edit control. Otherwise the value is recomputed from the
// timestamps; if that is also <= 0 or > 24h, the row is invalid.
// A row with no checkOut is still running, not invalid.
// Returns { hours: number|null, invalid: boolean, ongoing: boolean }.
export function displayPointageHours(item) {
  if (!item) return { hours: null, invalid: false, ongoing: false };
  if (!item.checkOut) return { hours: null, invalid: false, ongoing: true };
  const stored = Number(item.totalHours);
  if (Number.isFinite(stored) && stored > 0 && stored <= 24) {
    return { hours: Math.round(stored * 100) / 100, invalid: false, ongoing: false };
  }
  // Manual logs: the typed hours are the data and their 08:00/16:00
  // timestamps are fixed fillers — never recompute from them. An
  // absurd typed value is invalid, full stop.
  if (item.isManual) return { hours: null, invalid: true, ongoing: false };
  const inMs = Date.parse(item.checkIn);
  const outMs = Date.parse(item.checkOut);
  if (Number.isFinite(inMs) && Number.isFinite(outMs)) {
    const diff = (outMs - inMs) / 3600000;
    if (diff > 0 && diff <= 24) {
      return { hours: Math.round(diff * 100) / 100, invalid: false, ongoing: false };
    }
  }
  return { hours: null, invalid: true, ongoing: false };
}

export const usePointageData = (user) => {
  const [workers, setWorkers] = useState([]);
  const [pointageList, setPointageList] = useState([]);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [selectedMonth, setSelectedMonth] = useState('Tous');

  // 1. Fetch Workers
  useEffect(() => {
    if (!user) return;
    // Legacy exception (2026-10-29): workers without a userId are shown
    // to every signed-in employee; only workers WITH a userId are
    // restricted to their owner.
    const unsubscribe = onSnapshot(collection(db, "workers"), (snapshot) => {
      const w = snapshot.docs.map(doc => ({ ...doc.data(), id: doc.id }))
        .filter((d) => !d.userId || d.userId === user.uid);
      setWorkers(w.sort((a, b) => a.name.localeCompare(b.name)));
    });
    return () => unsubscribe();
  }, [user]);

  // 2. Fetch Pointages
  useEffect(() => {
    if (!user) return;
    // Same legacy exception as workers above.
    const unsubscribe = onSnapshot(collection(db, "pointages"), (snapshot) => {
      let records = snapshot.docs.map(doc => ({ ...doc.data(), id: doc.id }))
        .filter((d) => !d.userId || d.userId === user.uid);
      records.sort((a, b) => new Date(b.checkIn || b.date).getTime() - new Date(a.checkIn || a.date).getTime());
      setPointageList(records);
    });
    return () => unsubscribe();
  }, [user]);

  // Derived: Find active sessions per worker
  const activeSessions = useMemo(() => {
    const sessions = {};
    pointageList.forEach(p => {
      if (!p.checkOut && !p.isManual) {
        if (!sessions[p.workerId]) {
          sessions[p.workerId] = p;
        }
      }
    });
    return sessions;
  }, [pointageList]);

  // 3. Worker Management
  const addWorker = async (name) => {
    if (!name.trim() || !user) return;
    setIsSubmitting(true);
    try {
      await addDoc(collection(db, "workers"), {
        name: name.trim(),
        userId: user.uid,
        createdAt: new Date().toISOString()
      });
      toast.success("Ouvrier ajouté");
    } catch (e) {
      console.error(e);
      toast.error("Erreur d'ajout");
    } finally {
      setIsSubmitting(false);
    }
  };

  const removeWorker = async (workerId) => {
    if (!window.confirm("Êtes-vous sûr ? Ses pointages seront conservés.")) return;
    try {
      await deleteDoc(doc(db, "workers", workerId));
      toast.success("Ouvrier supprimé");
    } catch (e) {
      console.error(e);
      toast.error("Erreur de suppression");
    }
  };

  // 4. Timer Handling (Check-in, Bulk, Pause, Resume, Stop)
  const handleCheckIn = async (worker) => {
    if (!user) return;
    if (activeSessions[worker.id]) {
      toast.warning(`${worker.name} est déjà en service !`);
      return;
    }
    setIsSubmitting(true);
    const now = new Date();
    try {
      await addDoc(collection(db, "pointages"), {
        userId: user.uid,
        workerId: worker.id,
        workerName: worker.name,
        date: now.toLocaleDateString('fr-FR'),
        checkIn: now.toISOString(),
        checkOut: null,
        totalHours: 0,
        accumulatedHours: 0,
        isPaused: false,
        lastUnpausedAt: now.toISOString(),
        isManual: false
      });
      toast.success(`Timer démarré pour ${worker.name}`);
    } catch (e) {
      console.error(e);
      toast.error("Erreur de pointage");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleBulkCheckIn = async (workersArray) => {
    if (!user || workersArray.length === 0) return;
    setIsSubmitting(true);
    const now = new Date();
    
    try {
      const batch = writeBatch(db);
      let added = 0;

      workersArray.forEach(w => {
        if (!activeSessions[w.id]) {
          const docRef = doc(collection(db, "pointages"));
          batch.set(docRef, {
            userId: user.uid,
            workerId: w.id,
            workerName: w.name,
            date: now.toLocaleDateString('fr-FR'),
            checkIn: now.toISOString(),
            checkOut: null,
            totalHours: 0,
            accumulatedHours: 0,
            isPaused: false,
            lastUnpausedAt: now.toISOString(),
            isManual: false
          });
          added++;
        }
      });

      if (added > 0) {
        await batch.commit();
        toast.success(`Timer démarré pour ${added} ouvrier(s)`);
      } else {
        toast.info("Aucun nouveau timer à démarrer");
      }
    } catch (e) {
      console.error(e);
      toast.error("Erreur de lancement groupé");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handlePause = async (worker) => {
    const session = activeSessions[worker.id];
    if (!session || !user || session.isPaused) return;

    setIsSubmitting(true);
    const now = new Date();
    
    // Calculate hours from lastUnpausedAt up to NOW
    const unpausedAt = new Date(session.lastUnpausedAt || session.checkIn);
    const diffMs = now.getTime() - unpausedAt.getTime();
    const burstHours = diffMs / (1000 * 60 * 60);
    
    const newAccumulated = (session.accumulatedHours || 0) + burstHours;

    try {
      await updateDoc(doc(db, "pointages", session.id), {
        isPaused: true,
        accumulatedHours: newAccumulated,
        lastUnpausedAt: null 
      });
      toast.success(`${worker.name} est en pause`);
    } catch (e) {
      console.error(e);
      toast.error("Erreur de pause");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleResume = async (worker) => {
    const session = activeSessions[worker.id];
    if (!session || !user || !session.isPaused) return;

    setIsSubmitting(true);
    const now = new Date();

    try {
      await updateDoc(doc(db, "pointages", session.id), {
        isPaused: false,
        lastUnpausedAt: now.toISOString()
      });
      toast.success(`Reprise du travail pour ${worker.name}`);
    } catch (e) {
      console.error(e);
      toast.error("Erreur de reprise");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleCheckOut = async (worker) => {
    const session = activeSessions[worker.id];
    if (!session || !user) return;

    setIsSubmitting(true);
    const now = new Date();
    let finalAccumulated = session.accumulatedHours || 0;

    // If they were NOT paused, we need to add the final active burst of time
    if (!session.isPaused) {
      const unpausedAt = new Date(session.lastUnpausedAt || session.checkIn);
      const diffMs = now.getTime() - unpausedAt.getTime();
      const burstHours = diffMs / (1000 * 60 * 60);
      finalAccumulated += burstHours;
    }

    try {
      await updateDoc(doc(db, "pointages", session.id), {
        checkOut: now.toISOString(),
        totalHours: parseFloat(finalAccumulated.toFixed(2)),
        isPaused: false,
        lastUnpausedAt: null
      });
      toast.success(`Timer arrêté pour ${worker.name} (${finalAccumulated.toFixed(2)}h)`);
    } catch (e) {
      console.error(e);
      toast.error("Erreur de sortie");
    } finally {
      setIsSubmitting(false);
    }
  };

  // 5. Manual Log & Edits
  const handleAddManualLog = async (workerId, workerName, dateStr, hours) => {
    if (!user) return;
    setIsSubmitting(true);
    try {
      await addDoc(collection(db, "pointages"), {
        userId: user.uid,
        workerId,
        workerName,
        date: new Date(dateStr).toLocaleDateString('fr-FR'),
        checkIn: new Date(`${dateStr}T08:00:00`).toISOString(),
        checkOut: new Date(`${dateStr}T16:00:00`).toISOString(),
        totalHours: parseFloat(hours),
        isManual: true
      });
      toast.success("Heures manuelles ajoutées");
    } catch (e) {
      console.error(e);
      toast.error("Erreur d'ajout");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleUpdateHours = async (logId, newHours) => {
    try {
      await updateDoc(doc(db, "pointages", logId), {
        totalHours: parseFloat(newHours)
      });
      toast.success("Heures modifiées !");
    } catch {
      toast.error("Erreur de modification");
    }
  };

  const handleDeleteLog = async (logId) => {
    if (!window.confirm("Supprimer cet enregistrement ?")) return;
    try {
      await deleteDoc(doc(db, "pointages", logId));
      toast.success("Enregistrement supprimé");
    } catch {
      toast.error("Erreur de suppression");
    }
  };

  // 6. Pagination & Filtering
  const [currentPage, setCurrentPage] = useState(1);
  const ITEMS_PER_PAGE = 15;

  const months = ['Tous', ...new Set(pointageList.map(item => {
    const d = item.checkIn ? new Date(item.checkIn) : new Date();
    return d.toLocaleString('fr-FR', { month: 'long', year: 'numeric' });
  }))];

  useEffect(() => setCurrentPage(1), [selectedMonth]);

  const filteredList = useMemo(() => {
    if (selectedMonth === 'Tous') return pointageList;
    return pointageList.filter(item => {
      const d = item.checkIn ? new Date(item.checkIn) : new Date();
      return d.toLocaleString('fr-FR', { month: 'long', year: 'numeric' }) === selectedMonth;
    });
  }, [pointageList, selectedMonth]);

  const paginatedList = useMemo(() => {
    const start = (currentPage - 1) * ITEMS_PER_PAGE;
    return filteredList.slice(start, start + ITEMS_PER_PAGE);
  }, [filteredList, currentPage]);

  const totalPages = Math.ceil(filteredList.length / ITEMS_PER_PAGE);

  // 7. Monthly Aggregation
  // Audit fix phase 1: the bilan sums the DISPLAYED hours
  // (displayPointageHours), not the stored totalHours — invalid rows
  // (e.g. a 3264h session left running for months) contribute 0
  // instead of poisoning the monthly total. daysCount still counts
  // every row: the day happened, only its hours are unusable.
  const monthlySummary = useMemo(() => {
    if (selectedMonth === 'Tous') return [];

    const stats = {};
    filteredList.forEach(item => {
      if (!stats[item.workerId]) {
        stats[item.workerId] = { name: item.workerName, totalHours: 0, daysCount: 0 };
      }
      const d = displayPointageHours(item);
      if (!d.invalid && d.hours != null) stats[item.workerId].totalHours += d.hours;
      stats[item.workerId].daysCount += 1;
    });

    Object.values(stats).forEach(s => {
      s.totalHours = parseFloat(s.totalHours.toFixed(2));
    });

    return Object.values(stats).sort((a,b) => b.totalHours - a.totalHours);
  }, [filteredList, selectedMonth]);

  return {
    workers, pointageList, filteredList, paginatedList, activeSessions,
    currentPage, setCurrentPage, totalPages, ITEMS_PER_PAGE,
    months, selectedMonth, setSelectedMonth, monthlySummary,
    addWorker, removeWorker, 
    handleCheckIn, handleBulkCheckIn, handlePause, handleResume, handleCheckOut,
    handleAddManualLog, handleUpdateHours, handleDeleteLog,
    isSubmitting
  };
};
