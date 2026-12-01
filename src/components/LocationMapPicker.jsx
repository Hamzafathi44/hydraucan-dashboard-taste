import { useState, useEffect } from 'react';
import { MapContainer, TileLayer, Marker, useMap, useMapEvents, LayersControl } from 'react-leaflet';
import 'leaflet/dist/leaflet.css';
import L from 'leaflet';
import { X as CloseIcon, MapPin, Trash2, Navigation, Plus } from 'lucide-react';
import { toast } from 'sonner';
import { lambertMarocToWgs84, wgs84ToLambertMaroc } from '../utils/lambertMaroc';

// In-app location picker for the Réfection form (copy, 2026-11-29,
// audit fix phase 2). Replaces the old TopoMapPicker, which embedded
// the external TopoX.ma tool ("Unavailable", manual copy-paste of X/Y
// into the form). The worker now taps the map to drop a point — no
// external tool, no copy-paste. Stored format is identical to before
// ({ id, label, x, y, z, zone } with Lambert Maroc X/Y in metres),
// so existing entries and the "Carte" view keep working.
// Same props as the old picker ({ isOpen, onClose, onConfirm,
// initialPoints }) and lazy-loaded by RefectionView, so Leaflet +
// proj4 stay out of the main bundle. Tiles match SrmMapPicker / the
// Carte view (OSM Normal + Esri Satellite).

const DEFAULT_CENTER = [31.7917, -7.0926]; // Morocco overview

const ZONES = [
  'Maroc - Zone 1',
  'Maroc - Zone 2',
  'Maroc - Zone 3',
  'Maroc - Zone 4'
];

const ZONE_SHORT = {
  'Maroc - Zone 1': 'Zone 1 (Nord)',
  'Maroc - Zone 2': 'Zone 2 (Sud)',
  'Maroc - Zone 3': 'Zone 3 (Sahara Nord)',
  'Maroc - Zone 4': 'Zone 4 (Sahara Sud)'
};

// Cyan pin, matching the form's accents. A divIcon avoids the broken
// default Leaflet marker images in bundled builds.
const pickerIcon = L.divIcon({
  html: '<div style="width:16px;height:16px;background:#06b6d4;border:2.5px solid white;border-radius:50%;box-shadow:0 2px 6px rgba(0,0,0,0.4);"></div>',
  className: '',
  iconSize: [16, 16],
  iconAnchor: [8, 8],
  popupAnchor: [0, -10]
});

// Tap / click on the map drops a point at that spot (works with touch
// on phones — Leaflet fires click on tap). The map itself never
// recenters when a point is added.
function ClickToAdd({ onPick }) {
  useMapEvents({
    click(e) {
      onPick(e.latlng.lat, e.latlng.lng);
    }
  });
  return null;
}

// Centres the map on the device location when "Me localiser" is used.
function FlyTo({ target }) {
  const map = useMap();
  useEffect(() => {
    if (target) map.flyTo(target, 16);
  }, [map, target]);
  return null;
}

export default function LocationMapPicker({
  isOpen,
  onClose,
  onConfirm,
  initialPoints = []
}) {
  const [points, setPoints] = useState([]);
  const [zone, setZone] = useState('Maroc - Zone 1');
  const [manualX, setManualX] = useState('');
  const [manualY, setManualY] = useState('');
  const [flyTarget, setFlyTarget] = useState(null);

  // Phase 3 (Hydrogen): Escape closes the picker; lock body scroll
  // while it is open.
  useEffect(() => {
    if (!isOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [isOpen, onClose]);

  // Same "adjust state during render" reset pattern as the old picker:
  // the point list is reset from initialPoints when the modal opens.
  // initialPoints is a stable state reference from the parent (it only
  // changes on confirm), so comparing by identity is exact.
  const [prevPickerKey, setPrevPickerKey] = useState(null);
  const pickerKey = isOpen ? initialPoints : null;
  if (pickerKey !== prevPickerKey) {
    setPrevPickerKey(pickerKey);
    if (pickerKey !== null) {
      const initial = initialPoints || [];
      setPoints(initial);
      // New points use the zone of the first existing point, if any.
      if (initial.length > 0 && initial[0].zone) setZone(initial[0].zone);
      setFlyTarget(null);
    }
  }

  if (!isOpen) return null;

  const addPoint = (lat, lng) => {
    const lambert = wgs84ToLambertMaroc(lat, lng, zone);
    if (!lambert) {
      toast.error('Point hors du Maroc — choisissez un point au Maroc');
      return;
    }
    const nextLabel = `P${points.length + 1}`;
    setPoints((prev) => [
      ...prev,
      { id: Date.now(), label: nextLabel, x: lambert.x, y: lambert.y, z: 0, zone }
    ]);
  };

  const handleManualAdd = () => {
    const xNum = parseFloat(String(manualX).replace(',', '.'));
    const yNum = parseFloat(String(manualY).replace(',', '.'));
    if (Number.isNaN(xNum) || Number.isNaN(yNum)) {
      toast.error('Veuillez saisir des valeurs X et Y valides');
      return;
    }
    const nextLabel = `P${points.length + 1}`;
    setPoints((prev) => [
      ...prev,
      { id: Date.now(), label: nextLabel, x: Number(xNum.toFixed(2)), y: Number(yNum.toFixed(2)), z: 0, zone }
    ]);
    setManualX('');
    setManualY('');
    toast.success(`${nextLabel} ajouté`);
  };

  const handleRemovePoint = (id) => {
    setPoints((prev) => prev.filter((p) => p.id !== id));
  };

  const handleLocateMe = () => {
    if (!navigator.geolocation) {
      toast.error("La géolocalisation n'est pas supportée par ce navigateur.");
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const lat = pos.coords.latitude;
        const lng = pos.coords.longitude;
        setFlyTarget([lat, lng]);
        addPoint(lat, lng);
      },
      () => {
        toast.error("Veuillez autoriser l'accès à votre position dans le navigateur.");
      },
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 0 }
    );
  };

  const handleConfirm = () => {
    onConfirm(points);
    onClose();
  };

  // Markers for the map: each stored Lambert point converted back to
  // WGS84. A point that cannot be converted (e.g. a legacy raw value)
  // stays in the list below but gets no marker — never invented
  // coordinates.
  const markers = points
    .map((p) => ({ point: p, ll: lambertMarocToWgs84(p?.x, p?.y, p?.zone) }))
    .filter((m) => m.ll);

  const initialCenter =
    markers.length > 0
      ? [markers[0].ll.lat, markers[0].ll.lng]
      : DEFAULT_CENTER;
  const initialZoom = markers.length > 0 ? 15 : 6;

  return (
    <div className="fixed inset-0 z-[100] flex flex-col items-center justify-center p-2 sm:p-6 backdrop-blur-md bg-slate-900/60">
      <div className="relative w-full max-w-4xl h-[95vh] sm:h-[92vh] flex flex-col rounded-2xl sm:rounded-[32px] shadow-2xl overflow-hidden bg-white/95 border border-white/40">
        {/* Header */}
        <div className="px-3.5 sm:px-8 py-3 flex justify-between items-center bg-gradient-to-b from-white to-white/80 border-b border-slate-100">
          <div className="flex gap-3 items-center">
            <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-2xl bg-cyan-500/20 flex items-center justify-center text-cyan-500 ring-1 ring-cyan-500/30">
              <MapPin className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base sm:text-lg font-black text-slate-900">Choisir la localisation</h3>
              <p className="hidden sm:block text-[11px] sm:text-xs font-medium text-slate-500">
                Touchez la carte pour placer un point — X/Y calculés automatiquement
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            aria-label="Fermer la carte"
            className="w-9 h-9 flex items-center justify-center rounded-full bg-slate-50 border border-slate-200 hover:bg-rose-50 transition"
          >
            <CloseIcon className="w-5 h-5 text-slate-400" />
          </button>
        </div>

        {/* Map */}
        <div className="flex-grow w-full relative p-2 sm:p-3 bg-slate-50/50 min-h-0">
          <div className="w-full h-full rounded-2xl overflow-hidden ring-1 ring-slate-200/60 relative bg-white">
            <MapContainer
              center={initialCenter}
              zoom={initialZoom}
              scrollWheelZoom
              className="w-full h-full z-0 font-sans"
            >
              <LayersControl position="topright">
                <LayersControl.BaseLayer checked name="Normal">
                  <TileLayer
                    attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
                    url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
                  />
                </LayersControl.BaseLayer>
                <LayersControl.BaseLayer name="Satellite">
                  <TileLayer
                    attribution='&copy; <a href="https://www.esri.com/">Esri</a>'
                    url="https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
                  />
                </LayersControl.BaseLayer>
              </LayersControl>
              <ClickToAdd onPick={addPoint} />
              {flyTarget && <FlyTo target={flyTarget} />}
              {markers.map(({ point, ll }) => (
                <Marker key={point.id} position={[ll.lat, ll.lng]} icon={pickerIcon} />
              ))}
            </MapContainer>
            <div className="absolute top-3 left-3 z-[400]">
              <button
                type="button"
                onClick={handleLocateMe}
                className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white border border-slate-200 shadow-md text-blue-600 text-xs font-bold active:scale-95 transition"
              >
                <Navigation className="w-4 h-4" /> Me localiser
              </button>
            </div>
            {points.length === 0 && (
              <div className="absolute top-14 sm:top-3 inset-x-3 z-[400] pointer-events-none">
                <div className="px-3 py-2 rounded-lg shadow-xl bg-white/95 text-slate-900 border border-white text-center">
                  <p className="text-xs sm:text-sm font-bold">Touchez la carte pour placer un point</p>
                  <p className="hidden sm:block text-xs text-slate-500 font-medium">ou utilisez « Me localiser »</p>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Zone + manual X/Y fallback */}
        <div className="px-3.5 sm:px-8 py-2.5 bg-slate-100/80 border-t border-slate-200 grid grid-cols-2 sm:flex flex-wrap items-center gap-2">
          <select
            value={zone}
            onChange={(e) => setZone(e.target.value)}
            aria-label="Zone Lambert"
            className="col-span-2 w-full sm:w-auto px-2.5 py-2 rounded-xl text-xs font-semibold bg-white border border-slate-200 text-slate-700"
          >
            {ZONES.map((z) => (
              <option key={z} value={z}>{ZONE_SHORT[z]}</option>
            ))}
          </select>
          <input
            type="text"
            inputMode="decimal"
            placeholder="X (Lambert)"
            aria-label="Coordonnée X (Lambert)"
            value={manualX}
            onChange={(e) => setManualX(e.target.value)}
            className="w-full sm:w-36 px-3 py-1.5 rounded-xl text-xs font-mono bg-white border border-slate-200 focus:outline-none focus:ring-2 focus:ring-cyan-500"
          />
          <input
            type="text"
            inputMode="decimal"
            placeholder="Y (Lambert)"
            aria-label="Coordonnée Y (Lambert)"
            value={manualY}
            onChange={(e) => setManualY(e.target.value)}
            className="w-full sm:w-36 px-3 py-1.5 rounded-xl text-xs font-mono bg-white border border-slate-200 focus:outline-none focus:ring-2 focus:ring-cyan-500"
          />
          <button
            type="button"
            onClick={handleManualAdd}
            className="col-span-2 sm:col-span-1 px-3 py-1.5 rounded-xl text-xs font-bold bg-slate-800 text-white hover:bg-slate-900 transition"
          >
            + Ajouter
          </button>
        </div>

        {/* Points list */}
        <div className="px-4 sm:px-8 py-2.5 border-t border-slate-100 bg-white/90 max-h-28 overflow-y-auto">
          {points.length === 0 ? (
            <p className="text-xs text-slate-400 italic">
              Aucun point ajouté. Touchez la carte, utilisez « Me localiser », ou saisissez X/Y.
            </p>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
              {points.map((p) => (
                <div
                  key={p.id}
                  className="flex items-center justify-between bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 text-[11px]"
                >
                  <div>
                    <span className="font-bold text-slate-800 mr-2">{p.label}</span>
                    <span className="text-[10px] text-cyan-600 font-semibold">{p.zone}</span>
                    <div className="text-slate-600 font-mono">
                      X: {p.x} / Y: {p.y}
                    </div>
                  </div>
                  <button
                    onClick={() => handleRemovePoint(p.id)}
                    className="text-red-400 hover:text-red-600 p-1"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-4 sm:px-8 py-3 border-t border-slate-100 flex gap-2 bg-white">
          <button
            onClick={onClose}
            className="flex-1 sm:flex-none px-4 py-2 rounded-xl font-bold text-xs bg-white text-slate-600 border border-slate-200"
          >
            Annuler
          </button>
          <button
            onClick={handleConfirm}
            disabled={points.length === 0}
            className="flex-1 sm:flex-none px-6 py-2 rounded-xl font-black text-white text-xs bg-cyan-600 hover:bg-cyan-700 disabled:opacity-50 flex items-center justify-center gap-2"
          >
            <Plus className="w-4 h-4" /> Valider ({points.length})
          </button>
        </div>
      </div>
    </div>
  );
}
