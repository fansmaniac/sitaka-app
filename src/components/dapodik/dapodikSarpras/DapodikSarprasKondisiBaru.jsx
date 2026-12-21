import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { 
  Loader2, HardHat, FileSpreadsheet, Building2, MapPin, 
  Eye, Search, X, Download, ChevronLeft, ChevronRight, School, RefreshCw
} from 'lucide-react';
import { db } from '../../../firebase/config';
import { collection, getDocs, query, where } from 'firebase/firestore';
import ExcelJS from 'exceljs';

// =====================================================================
// UTILITY: CACHING LOKAL (INDEXEDDB)
// =====================================================================
const DB_NAME = "SitakaCacheDB_SarprasKondisi";
const STORE_NAME = "sarprasKondisiData";
const CACHE_EXPIRY_HOURS = 12;

const initDB = () => {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = (e) => {
      const database = e.target.result;
      if (!database.objectStoreNames.contains(STORE_NAME)) {
        database.createObjectStore(STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
};

const saveToCache = async (key, data) => {
  try {
    const database = await initDB();
    return new Promise((resolve, reject) => {
      const tx = database.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put({ data, timestamp: Date.now() }, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    console.warn("Gagal menyimpan cache Kondisi Sarpras:", err);
  }
};

const getFromCache = async (key) => {
  try {
    const database = await initDB();
    return new Promise((resolve) => {
      const tx = database.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(key);
      req.onsuccess = () => {
        const result = req.result;
        if (result) {
          const hoursOld = (Date.now() - result.timestamp) / (1000 * 60 * 60);
          if (hoursOld < CACHE_EXPIRY_HOURS) return resolve(result.data);
        }
        resolve(null);
      };
      req.onerror = () => resolve(null);
    });
  } catch (err) {
    return null;
  }
};

// =====================================================================
// UTILITY FUNCTIONS
// =====================================================================
const KABUPATEN_LIST = [
  "BENGKAYANG", "KAPUAS HULU", "KAYONG UTARA", "KETAPANG", 
  "KUBU RAYA", "LANDAK", "MELAWI", "MEMPAWAH", "PONTIANAK", 
  "SAMBAS", "SANGGAU", "SEKADAU", "SINGKAWANG", "SINTANG"
];

const cleanKabupatenName = (rawName) => {
  if (!rawName) return "TIDAK DIKETAHUI";
  let name = String(rawName).toUpperCase().replace(/^(KAB\.|KABUPATEN|KOTA)\s+/i, '').trim();
  const found = KABUPATEN_LIST.find(kab => name.includes(kab));
  if (found) return found;
  return name; 
};

// Helper pencarian value angka untuk data Sarpras mentah
const getVal = (obj, keyName) => {
  if (!obj) return 0;
  const searchKey = String(keyName).toLowerCase().trim();
  const key = Object.keys(obj).find(k => String(k).toLowerCase().trim() === searchKey);
  if (!key) return 0;

  const val = obj[key];
  if (typeof val === 'number') return val;
  if (typeof val === 'string') {
    const parsed = parseInt(val.replace(/[^0-9]/g, ''), 10);
    return isNaN(parsed) ? 0 : parsed;
  }
  return 0;
};

// Helper pencarian value teks (NPSN, Nama Sekolah, Kecamatan, dll)
const getStrVal = (obj, keyName) => {
  if (!obj) return '';
  const searchKey = String(keyName).toLowerCase().trim();
  const key = Object.keys(obj).find(k => String(k).toLowerCase().trim() === searchKey);
  return key && obj[key] !== undefined && obj[key] !== null ? String(obj[key]).trim() : '';
};

// Identifikasi Jenjang Khusus Rombel vs Kelas (Hanya TK yang dihitung di baris TK)
const getJenjang = (item) => {
  const j = String(getStrVal(item, 'bentuk_pendidikan') || getStrVal(item, 'jenjang') || '').toUpperCase().trim();

  if (j === 'TK') return 'TK';
  if (['SD', 'SPK SD'].includes(j)) return 'SD';
  if (['SMP', 'SPK SMP'].includes(j)) return 'SMP';
  if (['SMA', 'SPK SMA'].includes(j)) return 'SMA';
  if (['SMK'].includes(j)) return 'SMK';
  if (['SLB', 'SDLB', 'SMPLB', 'SMALB'].includes(j)) return 'SLB';
  if (['PKBM', 'SKB'].includes(j)) return 'NON FORMAL';

  if (j.includes('TK')) return 'TK';
  if (j.includes('SD') && !j.includes('SLB')) return 'SD';
  if (j.includes('SMP') && !j.includes('SLB')) return 'SMP';
  if (j.includes('SMA') && !j.includes('SLB')) return 'SMA';
  if (j.includes('SMK')) return 'SMK';

  return 'LAINNYA';
};

const KONDISI_OPTIONS = [
  { key: 'SEMUA', label: 'Semua Kondisi', activeClass: 'bg-gray-800 text-white border-gray-800' },
  { key: 'BAIK', label: 'Baik', activeClass: 'bg-emerald-600 text-white border-emerald-600' },
  { key: 'RR', label: 'Rusak Ringan', activeClass: 'bg-lime-600 text-white border-lime-600' },
  { key: 'RS', label: 'Rusak Sedang', activeClass: 'bg-amber-600 text-white border-amber-600' },
  { key: 'RB', label: 'Rusak Berat', activeClass: 'bg-rose-600 text-white border-rose-600' },
  { key: 'LAYAK', label: 'Layak Pakai', activeClass: 'bg-blue-600 text-white border-blue-600' },
  { key: 'TIDAK_LAYAK', label: 'Tidak Layak', activeClass: 'bg-red-600 text-white border-red-600' }
];

export default function DapodikSarprasKondisi({ selectedYear = '2026' }) {
  const [rawSekolah, setRawSekolah] = useState([]);
  const [rawSarpras, setRawSarpras] = useState([]);
  const [loading, setLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);

  // State untuk Filter Komponen Utama
  const [filterWilayah, setFilterWilayah] = useState('SEMUA');
  const [filterStatus, setFilterStatus] = useState('SEMUA');

  // State untuk Modal Rincian Per Sekolah
  const [modalOpen, setModalOpen] = useState(false);
  const [modalJenjangKey, setModalJenjangKey] = useState('TK');
  const [modalJenjangLabel, setModalJenjangLabel] = useState('TK');
  const [modalKondisi, setModalKondisi] = useState('SEMUA');
  const [modalSearch, setModalSearch] = useState('');
  const [modalWilayahFilter, setModalWilayahFilter] = useState('SEMUA');
  const [modalStatusFilter, setModalStatusFilter] = useState('SEMUA');
  const [currentPage, setCurrentPage] = useState(1);
  const rowsPerPage = 15;

  // 1. Ambil Data dari Cache IndexedDB atau Firebase (Sekolah Agregasi & Sarpras Raw)
  const fetchRawData = useCallback(async (forceRefresh = false) => {
    if (forceRefresh) {
      setIsRefreshing(true);
    } else {
      setLoading(true);
    }

    const cacheKey = `sarpras_kondisi_v1_${selectedYear}`;

    try {
      if (!forceRefresh) {
        const cachedData = await getFromCache(cacheKey);
        if (cachedData && Array.isArray(cachedData.sekolahList) && Array.isArray(cachedData.sarprasList)) {
          setRawSekolah(cachedData.sekolahList);
          setRawSarpras(cachedData.sarprasList);
          setLoading(false);
          return;
        }
      }

      const sekolahRef = query(collection(db, 'sekolah_agregasi'), where("tahun_data", "==", selectedYear));
      const sarprasRef = query(collection(db, 'data_sarpras_chunks'), where("tahun_data", "==", selectedYear));
      
      const [sekolahSnap, sarprasSnap] = await Promise.all([
        getDocs(sekolahRef),
        getDocs(sarprasRef)
      ]);

      const sekolahList = [];
      sekolahSnap.forEach(doc => {
        if (doc.id.includes('_chunk_')) {
          const chunk = doc.data().data_agregasi || [];
          sekolahList.push(...chunk);
        }
      });

      const sarprasList = [];
      sarprasSnap.forEach(doc => {
        const chunk = doc.data().data || [];
        sarprasList.push(...chunk);
      });

      setRawSekolah(sekolahList);
      setRawSarpras(sarprasList);

      // Simpan hasil terbaru ke IndexedDB
      await saveToCache(cacheKey, { sekolahList, sarprasList });
    } catch (error) {
      console.error("Gagal menarik data Kondisi Sarpras:", error);
    } finally {
      setLoading(false);
      setIsRefreshing(false);
    }
  }, [selectedYear]);

  useEffect(() => {
    fetchRawData(false);
  }, [fetchRawData]);

  // Reset halaman modal saat filter di dalam modal berubah
  useEffect(() => {
    setCurrentPage(1);
  }, [modalKondisi, modalSearch, modalWilayahFilter, modalStatusFilter, modalJenjangKey]);

  // Map Lookup Rombel per NPSN dari sekolah_agregasi (untuk tampilan rincian per sekolah)
  const rombelByNpsn = useMemo(() => {
    const map = new Map();
    rawSekolah.forEach(s => {
      const npsn = getStrVal(s, 'npsn');
      if (npsn) {
        map.set(npsn, parseInt(s.rombel_total) || 0);
      }
    });
    return map;
  }, [rawSekolah]);

  // Handler Buka Modal Rincian Sekolah
  const handleBukaRincianSekolah = (jenjangKey, jenjangLabel, kondisiAwal = 'SEMUA') => {
    setModalJenjangKey(jenjangKey);
    setModalJenjangLabel(jenjangLabel);
    setModalKondisi(kondisiAwal);
    setModalSearch('');
    setModalWilayahFilter('SEMUA');
    setModalStatusFilter(filterStatus);
    setCurrentPage(1);
    setModalOpen(true);
  };

  // 2. Engine Komputasi & Filter Dinamis Tabel Utama
  const dataAggregated = useMemo(() => {
    const agg = {
      'TK': { key: 'TK', jenjang: 'TK', kelas_count: 0, rombel: 0, baik: 0, rr: 0, rs: 0, rb: 0 },
      'SD': { key: 'SD', jenjang: 'SD', kelas_count: 0, rombel: 0, baik: 0, rr: 0, rs: 0, rb: 0 },
      'SMP': { key: 'SMP', jenjang: 'SMP', kelas_count: 0, rombel: 0, baik: 0, rr: 0, rs: 0, rb: 0 },
      'SMA': { key: 'SMA', jenjang: 'SMA', kelas_count: 0, rombel: 0, baik: 0, rr: 0, rs: 0, rb: 0 },
      'SMK': { key: 'SMK', jenjang: 'SMK', kelas_count: 0, rombel: 0, baik: 0, rr: 0, rs: 0, rb: 0 },
      'SLB': { key: 'SLB', jenjang: 'SLB', kelas_count: 0, rombel: 0, baik: 0, rr: 0, rs: 0, rb: 0 },
      'NON FORMAL': { key: 'NON FORMAL', jenjang: 'Non Formal (PKBM, SKB)', kelas_count: 0, rombel: 0, baik: 0, rr: 0, rs: 0, rb: 0 },
      'LAINNYA': { key: 'LAINNYA', jenjang: 'Jenjang Lainnya', kelas_count: 0, rombel: 0, baik: 0, rr: 0, rs: 0, rb: 0 }
    };

    // LOOPING PERTAMA: Data Sekolah Agregasi (Jumlah Rombel)
    rawSekolah.forEach(sekolah => {
      const jenjang = getJenjang(sekolah);
      if (!agg[jenjang]) return;

      const kabSekolah = cleanKabupatenName(sekolah.kabupaten || sekolah['Kabupaten/Kota']);
      if (filterWilayah !== 'SEMUA' && kabSekolah !== filterWilayah) return;

      const statusSekolah = String(sekolah.status_sekolah || '').toUpperCase().trim();
      if (filterStatus !== 'SEMUA' && statusSekolah !== filterStatus) return;

      const totalRombel = parseInt(sekolah.rombel_total) || 0;
      agg[jenjang].rombel += totalRombel;
    });

    // LOOPING KEDUA: Data Sarpras Chunks (Kondisi Ruang Kelas & Total Kelas)
    rawSarpras.forEach(sarpras => {
      const jenjang = getJenjang(sarpras);
      if (!agg[jenjang]) return;

      const kabSarpras = cleanKabupatenName(sarpras.kabupaten || sarpras['Kabupaten/Kota']);
      if (filterWilayah !== 'SEMUA' && kabSarpras !== filterWilayah) return;

      const statusSarpras = String(sarpras.status_sekolah || '').toUpperCase().trim();
      if (filterStatus !== 'SEMUA' && statusSarpras !== filterStatus) return;

      const baik = getVal(sarpras, 'ruang_kelas_baik');
      const rr = getVal(sarpras, 'ruang_kelas_rusak_ringan');
      const rs = getVal(sarpras, 'ruang_kelas_rusak_sedang');
      const rb = getVal(sarpras, 'ruang_kelas_rusak_berat');

      agg[jenjang].baik += baik;
      agg[jenjang].rr += rr;
      agg[jenjang].rs += rs;
      agg[jenjang].rb += rb;
      agg[jenjang].kelas_count += (baik + rr + rs + rb);
    });

    let finalData = Object.values(agg);
    if (agg['LAINNYA'].kelas_count === 0 && agg['LAINNYA'].rombel === 0) {
      finalData = finalData.filter(d => d.key !== 'LAINNYA');
    }

    return finalData;
  }, [rawSekolah, rawSarpras, filterWilayah, filterStatus]);

  // 3. Daftar Wilayah (Kabupaten atau Kecamatan) untuk Dropdown di Modal
  const modalWilayahOptions = useMemo(() => {
    if (!modalOpen) return [];
    const list = [];
    rawSarpras.forEach(item => {
      if (getJenjang(item) !== modalJenjangKey) return;
      const kab = cleanKabupatenName(getStrVal(item, 'kabupaten') || getStrVal(item, 'Kabupaten/Kota'));
      if (filterWilayah !== 'SEMUA' && kab !== filterWilayah) return;

      const label = filterWilayah === 'SEMUA'
        ? kab
        : (getStrVal(item, 'kecamatan') || 'TIDAK DIKETAHUI').toUpperCase();
      list.push(label);
    });
    return [...new Set(list)].sort();
  }, [modalOpen, rawSarpras, modalJenjangKey, filterWilayah]);

  // 4. Data Rincian Per Sekolah untuk Modal
  const dataSekolahModal = useMemo(() => {
    if (!modalOpen || !rawSarpras.length) return [];

    const result = [];
    const q = modalSearch.trim().toLowerCase();

    rawSarpras.forEach(item => {
      if (getJenjang(item) !== modalJenjangKey) return;

      const kab = cleanKabupatenName(getStrVal(item, 'kabupaten') || getStrVal(item, 'Kabupaten/Kota'));
      if (filterWilayah !== 'SEMUA' && kab !== filterWilayah) return;

      const kec = (getStrVal(item, 'kecamatan') || 'TIDAK DIKETAHUI').toUpperCase();
      if (modalWilayahFilter !== 'SEMUA') {
        const targetWil = filterWilayah === 'SEMUA' ? kab : kec;
        if (targetWil !== modalWilayahFilter) return;
      }

      const status = (getStrVal(item, 'status_sekolah') || '').toUpperCase();
      if (modalStatusFilter !== 'SEMUA' && status !== modalStatusFilter) return;

      const baik = getVal(item, 'ruang_kelas_baik');
      const rr = getVal(item, 'ruang_kelas_rusak_ringan');
      const rs = getVal(item, 'ruang_kelas_rusak_sedang');
      const rb = getVal(item, 'ruang_kelas_rusak_berat');
      const layak = baik + rr;
      const tidakLayak = rs + rb;
      const totalKelas = layak + tidakLayak;

      // Filter berdasarkan kondisi yang dipilih
      if (modalKondisi === 'BAIK' && baik <= 0) return;
      if (modalKondisi === 'RR' && rr <= 0) return;
      if (modalKondisi === 'RS' && rs <= 0) return;
      if (modalKondisi === 'RB' && rb <= 0) return;
      if (modalKondisi === 'LAYAK' && layak <= 0) return;
      if (modalKondisi === 'TIDAK_LAYAK' && tidakLayak <= 0) return;

      const npsn = getStrVal(item, 'npsn') || '-';
      const namaSekolah = getStrVal(item, 'nama_sekolah') || '-';
      const jenjangAsli = (getStrVal(item, 'bentuk_pendidikan') || getStrVal(item, 'jenjang') || modalJenjangKey).toUpperCase();

      if (q) {
        const matchNama = namaSekolah.toLowerCase().includes(q);
        const matchNpsn = npsn.toLowerCase().includes(q);
        const matchKec = kec.toLowerCase().includes(q);
        const matchKab = kab.toLowerCase().includes(q);
        if (!matchNama && !matchNpsn && !matchKec && !matchKab) return;
      }

      const rombel = rombelByNpsn.get(npsn) || 0;
      const selisih = layak - rombel;

      result.push({
        npsn,
        nama_sekolah: namaSekolah,
        kabupaten: kab,
        kecamatan: kec,
        jenjang: jenjangAsli,
        status: status || '-',
        rombel,
        total_kelas: totalKelas,
        baik,
        rr,
        rs,
        rb,
        layak,
        tidak_layak: tidakLayak,
        selisih
      });
    });

    // Urutkan: jika filter kondisi spesifik, urutkan dari jumlah terbanyak di kondisi tsb; jika SEMUA, urutkan abjad nama sekolah
    result.sort((a, b) => {
      if (modalKondisi === 'BAIK') return b.baik - a.baik || a.nama_sekolah.localeCompare(b.nama_sekolah);
      if (modalKondisi === 'RR') return b.rr - a.rr || a.nama_sekolah.localeCompare(b.nama_sekolah);
      if (modalKondisi === 'RS') return b.rs - a.rs || a.nama_sekolah.localeCompare(b.nama_sekolah);
      if (modalKondisi === 'RB') return b.rb - a.rb || a.nama_sekolah.localeCompare(b.nama_sekolah);
      if (modalKondisi === 'LAYAK') return b.layak - a.layak || a.nama_sekolah.localeCompare(b.nama_sekolah);
      if (modalKondisi === 'TIDAK_LAYAK') return b.tidak_layak - a.tidak_layak || a.nama_sekolah.localeCompare(b.nama_sekolah);
      return a.nama_sekolah.localeCompare(b.nama_sekolah);
    });

    return result;
  }, [modalOpen, rawSarpras, modalJenjangKey, filterWilayah, modalWilayahFilter, modalStatusFilter, modalKondisi, modalSearch, rombelByNpsn]);

  // Total Footer Modal
  const totalsModal = useMemo(() => {
    return dataSekolahModal.reduce((acc, curr) => {
      acc.rombel += curr.rombel;
      acc.total_kelas += curr.total_kelas;
      acc.baik += curr.baik;
      acc.rr += curr.rr;
      acc.rs += curr.rs;
      acc.rb += curr.rb;
      acc.layak += curr.layak;
      acc.tidak_layak += curr.tidak_layak;
      return acc;
    }, { rombel: 0, total_kelas: 0, baik: 0, rr: 0, rs: 0, rb: 0, layak: 0, tidak_layak: 0 });
  }, [dataSekolahModal]);

  // 5. Fungsi Ekspor Tabel Utama ke Excel (.xlsx) dengan Merge Cells
  const downloadExcelKondisi = async () => {
    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet('Kondisi Sarpras Ruang Kelas');

    worksheet.columns = [
      { header: 'Jenjang', key: 'jenjang', width: 25 },
      { header: 'Total Ruang Kelas', key: 'kelas_count', width: 20 },
      { header: 'Jumlah Rombel', key: 'rombel', width: 15 },
      { header: 'Kondisi Ruang Kelas', key: 'kondisi', width: 20 },
      { header: 'Jumlah Ruang Kelas', key: 'jumlah_kelas', width: 20 },
      { header: 'Sub Jumlah', key: 'sub_jumlah', width: 15 },
      { header: 'Selisih (Layak - Rombel)', key: 'selisih', width: 25 }
    ];

    let currentRow = 2;

    dataAggregated.forEach((row) => {
      if (row.kelas_count === 0 && row.rombel === 0) return;

      const layak = row.baik + row.rr;
      const tidakLayak = row.rs + row.rb;
      const selisih = layak - row.rombel;

      worksheet.addRows([
        { jenjang: row.jenjang, kelas_count: row.kelas_count, rombel: row.rombel, kondisi: 'Baik', jumlah_kelas: row.baik, sub_jumlah: layak, selisih: selisih },
        { jenjang: row.jenjang, kelas_count: row.kelas_count, rombel: row.rombel, kondisi: 'Rusak Ringan', jumlah_kelas: row.rr, sub_jumlah: layak, selisih: selisih },
        { jenjang: row.jenjang, kelas_count: row.kelas_count, rombel: row.rombel, kondisi: 'Rusak Sedang', jumlah_kelas: row.rs, sub_jumlah: tidakLayak, selisih: selisih },
        { jenjang: row.jenjang, kelas_count: row.kelas_count, rombel: row.rombel, kondisi: 'Rusak Berat', jumlah_kelas: row.rb, sub_jumlah: tidakLayak, selisih: selisih }
      ]);

      worksheet.mergeCells(`A${currentRow}:A${currentRow + 3}`);
      worksheet.mergeCells(`B${currentRow}:B${currentRow + 3}`);
      worksheet.mergeCells(`C${currentRow}:C${currentRow + 3}`);
      worksheet.mergeCells(`F${currentRow}:F${currentRow + 1}`);
      worksheet.mergeCells(`F${currentRow + 2}:F${currentRow + 3}`);
      worksheet.mergeCells(`G${currentRow}:G${currentRow + 3}`);

      ['A', 'B', 'C', 'F', 'G'].forEach(col => {
        worksheet.getCell(`${col}${currentRow}`).alignment = { vertical: 'middle', horizontal: 'center' };
      });

      currentRow += 4;
    });

    worksheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    worksheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD97706' } };

    const buffer = await workbook.xlsx.writeBuffer();
    const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `Analisis_Kondisi_Sarpras_Kelas_${filterWilayah}_${filterStatus}_${selectedYear}.xlsx`;
    link.click();
  };

  // 6. Fungsi Ekspor Rincian Sekolah di Modal ke Excel (.xlsx)
  const downloadExcelModalSekolah = async () => {
    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet(`Rincian ${modalJenjangKey}`);

    worksheet.columns = [
      { header: 'No', key: 'no', width: 6 },
      { header: 'NPSN', key: 'npsn', width: 14 },
      { header: 'Nama Sekolah', key: 'nama_sekolah', width: 42 },
      { header: 'Kabupaten/Kota', key: 'kabupaten', width: 20 },
      { header: 'Kecamatan', key: 'kecamatan', width: 24 },
      { header: 'Jenjang', key: 'jenjang', width: 12 },
      { header: 'Status', key: 'status', width: 12 },
      { header: 'Rombel', key: 'rombel', width: 10 },
      { header: 'Total Kelas', key: 'total_kelas', width: 12 },
      { header: 'Baik', key: 'baik', width: 10 },
      { header: 'Rusak Ringan', key: 'rr', width: 14 },
      { header: 'Rusak Sedang', key: 'rs', width: 14 },
      { header: 'Rusak Berat', key: 'rb', width: 14 },
      { header: 'Layak Pakai', key: 'layak', width: 14 },
      { header: 'Tidak Layak', key: 'tidak_layak', width: 14 },
      { header: 'Selisih (Layak - Rombel)', key: 'selisih', width: 22 }
    ];

    dataSekolahModal.forEach((item, idx) => {
      worksheet.addRow({ no: idx + 1, ...item });
    });

    const totalRow = worksheet.addRow({
      no: '',
      npsn: '',
      nama_sekolah: `TOTAL (${dataSekolahModal.length} SEKOLAH)`,
      kabupaten: '',
      kecamatan: '',
      jenjang: '',
      status: '',
      rombel: totalsModal.rombel,
      total_kelas: totalsModal.total_kelas,
      baik: totalsModal.baik,
      rr: totalsModal.rr,
      rs: totalsModal.rs,
      rb: totalsModal.rb,
      layak: totalsModal.layak,
      tidak_layak: totalsModal.tidak_layak,
      selisih: totalsModal.layak - totalsModal.rombel
    });

    worksheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    worksheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD97706' } };
    totalRow.font = { bold: true, color: { argb: 'FF78350F' } };
    totalRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEF3C7' } };

    const buffer = await workbook.xlsx.writeBuffer();
    const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    const safeJenjang = modalJenjangKey.replace(/\s+/g, '_');
    link.download = `Rincian_Sekolah_Kondisi_${safeJenjang}_${modalKondisi}_${filterWilayah}_${selectedYear}.xlsx`;
    link.click();
  };

  if (loading) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center bg-white rounded-3xl border border-gray-100 shadow-sm p-8 min-h-[400px]">
        <Loader2 className="animate-spin text-cyan-600 mb-4" size={48} />
        <p className="font-bold text-gray-500 uppercase tracking-widest text-sm">Menghitung Agregasi Rombel & Sarpras...</p>
      </div>
    );
  }

  // Hitung Total Validasi & Pagination Modal
  const totalRombelDashboard = dataAggregated.reduce((acc, curr) => acc + curr.rombel, 0);
  const totalPages = Math.ceil(dataSekolahModal.length / rowsPerPage) || 1;
  const startIndex = (currentPage - 1) * rowsPerPage;
  const currentModalRows = dataSekolahModal.slice(startIndex, startIndex + rowsPerPage);

  return (
    <div className="bg-white rounded-3xl shadow-sm border border-gray-100 flex-1 flex flex-col overflow-hidden relative animate-in fade-in duration-300">
      
      {/* HEADER UTAMA + KONTROL FILTER & UNDUH DI POJOK KANAN */}
      <div className="p-5 border-b border-gray-100 flex flex-col md:flex-row items-start md:items-center justify-between gap-4 bg-gray-50/50">
        <div className="flex items-center gap-3">
          <div className="bg-amber-100 p-2 rounded-lg text-amber-600">
            <HardHat size={20} />
          </div>
          <div>
            <h3 className="font-black text-gray-800 uppercase tracking-tight text-sm">Kalkulasi Ketersediaan Ruang Kelas</h3>
            <p className="text-[10px] font-bold text-gray-400 uppercase tracking-widest mt-1">
              Total Rombel Valid: {totalRombelDashboard.toLocaleString()} • Klik angka kondisi atau tombol rincian untuk melihat daftar sekolah
            </p>
          </div>
        </div>

        {/* ELEMEN DI POJOK KANAN JUDUL */}
        <div className="flex flex-wrap items-center gap-3 w-full md:w-auto justify-end">
          
          {/* Dropdown Filter Wilayah (Identifikasi Kabupaten / Kota) */}
          <div className="flex items-center bg-white border border-gray-200 rounded-xl px-2.5 py-1.5 shadow-sm text-xs font-bold text-gray-700">
            <MapPin size={14} className="text-gray-400 mr-1.5 shrink-0" />
            <select
              value={filterWilayah}
              onChange={(e) => setFilterWilayah(e.target.value)}
              className="bg-transparent outline-none cursor-pointer pr-4 font-black uppercase"
            >
              <option value="SEMUA">Semua Wilayah</option>
              {KABUPATEN_LIST.map((kab) => (
                <option key={kab} value={kab}>
                  {kab === "PONTIANAK" || kab === "SINGKAWANG" ? `KOTA ${kab}` : `KAB. ${kab}`}
                </option>
              ))}
            </select>
          </div>

          {/* Dropdown Filter Status Sekolah */}
          <div className="flex items-center bg-white border border-gray-200 rounded-xl px-2.5 py-1.5 shadow-sm text-xs font-bold text-gray-700">
            <Building2 size={14} className="text-gray-400 mr-1.5 shrink-0" />
            <select
              value={filterStatus}
              onChange={(e) => setFilterStatus(e.target.value)}
              className="bg-transparent outline-none cursor-pointer pr-4 font-black uppercase"
            >
              <option value="SEMUA">Semua Status</option>
              <option value="NEGERI">Negeri</option>
              <option value="SWASTA">Swasta</option>
            </select>
          </div>

          {/* Tombol Muat Ulang Paksa dari Firebase */}
          <button
            onClick={() => fetchRawData(true)}
            disabled={isRefreshing}
            title="Sinkronkan ulang data terbaru dari server"
            className="flex items-center justify-center p-2 bg-white text-gray-500 hover:text-amber-600 hover:border-amber-300 rounded-xl border border-gray-200 shadow-sm transition-all active:scale-95 disabled:opacity-50"
          >
            <RefreshCw size={15} className={isRefreshing ? 'animate-spin text-amber-600' : ''} />
          </button>

          {/* Tombol Unduh Format Excel */}
          <button
            onClick={downloadExcelKondisi}
            className="flex items-center gap-1.5 bg-amber-50 text-amber-700 hover:bg-amber-600 hover:text-white px-4 py-2 rounded-xl font-black uppercase text-[10px] md:text-xs shadow-sm border border-amber-200 transition-all active:scale-95"
          >
            <FileSpreadsheet size={14} /> Unduh Excel (.XLSX)
          </button>
        </div>
      </div>

      {/* AREA PRESENTASI DATA TABEL MERGE */}
      <div className="flex-1 overflow-auto p-4 custom-scrollbar">
        <table className="w-full text-center border-collapse border border-gray-200">
          <thead className="bg-gray-100 sticky top-0 z-10 shadow-sm">
            <tr className="text-[10px] md:text-xs font-black uppercase text-gray-600">
              <th className="border border-gray-200 p-3 w-[16%]">Jenjang</th>
              <th className="border border-gray-200 p-3 w-[10%]">Jumlah Kelas</th>
              <th className="border border-gray-200 p-3 w-[14%]">Jumlah Rombel</th>
              <th className="border border-gray-200 p-3 w-[15%]">Kondisi Ruang Kelas</th>
              <th className="border border-gray-200 p-3 w-[15%]">Jumlah Ruang Kelas</th>
              <th className="border border-gray-200 p-3 w-[11%]">Sub Jumlah</th>
              <th className="border border-gray-200 p-3 w-[19%]">Selisih<br/><span className="text-[9px] text-gray-400">(Layak - Rombel)</span></th>
            </tr>
          </thead>
          <tbody className="text-xs md:text-sm text-gray-700">
            {dataAggregated.map((row, idx) => {
              if (row.kelas_count === 0 && row.rombel === 0) return null;

              const layakPakai = row.baik + row.rr;
              const tidakLayak = row.rs + row.rb;
              const selisih = layakPakai - row.rombel;
              const selisihStatus = selisih < 0 ? 'text-red-600 bg-red-50' : 'text-emerald-600 bg-emerald-50';
              const bgRow = idx % 2 === 0 ? 'bg-white' : 'bg-gray-50/30';

              return (
                <React.Fragment key={row.key}>
                  {/* BARIS 1: BAIK */}
                  <tr className={`${bgRow} hover:bg-cyan-50/30 transition-colors`}>
                    <td className="border border-gray-200 p-3 font-black uppercase text-cyan-800" rowSpan={4}>
                      <div className="flex flex-col items-center justify-center gap-2">
                        <span>{row.jenjang}</span>
                        <button
                          onClick={() => handleBukaRincianSekolah(row.key, row.jenjang, 'SEMUA')}
                          className="inline-flex items-center gap-1.5 bg-cyan-50 text-cyan-700 hover:bg-cyan-600 hover:text-white px-3 py-1.5 rounded-xl text-[10px] font-black uppercase transition-colors border border-cyan-200 shadow-sm"
                          title={`Lihat semua sekolah jenjang ${row.jenjang}`}
                        >
                          <Eye size={12} /> Rincian Sekolah
                        </button>
                      </div>
                    </td>
                    <td className="border border-gray-200 p-3 font-bold text-lg text-indigo-600 bg-indigo-50/30" rowSpan={4}>
                      {row.kelas_count.toLocaleString()}
                    </td>
                    <td className="border border-gray-200 p-3 font-bold text-lg text-gray-800" rowSpan={4}>
                      {row.rombel.toLocaleString()}
                    </td>
                    
                    <td className="border border-gray-200 p-2 text-left pl-4 font-semibold text-emerald-600">Baik</td>
                    <td className="border border-gray-200 p-2 font-bold text-gray-600">
                      <button
                        onClick={() => handleBukaRincianSekolah(row.key, row.jenjang, 'BAIK')}
                        disabled={row.baik === 0}
                        className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg hover:bg-emerald-50 hover:text-emerald-700 transition-colors disabled:opacity-40 disabled:cursor-not-allowed group"
                        title={`Lihat sekolah ${row.jenjang} dengan ruang kelas Baik`}
                      >
                        <span className="group-hover:underline">{row.baik.toLocaleString()}</span>
                        {row.baik > 0 && <Eye size={12} className="opacity-40 group-hover:opacity-100 text-emerald-600" />}
                      </button>
                    </td>
                    
                    <td className="border border-gray-200 p-2 font-bold text-blue-700 bg-blue-50/30" rowSpan={2}>
                      <button
                        onClick={() => handleBukaRincianSekolah(row.key, row.jenjang, 'LAYAK')}
                        disabled={layakPakai === 0}
                        className="flex flex-col items-center w-full py-1 rounded-xl hover:bg-blue-100/60 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                        title={`Lihat sekolah ${row.jenjang} dengan ruang Layak Pakai`}
                      >
                        <span className="text-lg">{layakPakai.toLocaleString()}</span>
                        <span className="text-[9px] uppercase text-blue-500 font-black tracking-wider">Layak Pakai</span>
                      </button>
                    </td>
                    
                    <td className={`border border-gray-200 p-3 font-black text-xl ${selisihStatus}`} rowSpan={4}>
                      <div className="flex flex-col items-center justify-center gap-1">
                        {selisih.toLocaleString()}
                        {selisih < 0 ? (
                          <span className="text-[10px] bg-red-100 text-red-600 px-2.5 py-1 rounded-full uppercase tracking-wider font-black shadow-sm">
                            Kekurangan Ruang
                          </span>
                        ) : (
                          <span className="text-[10px] bg-emerald-100 text-emerald-700 px-2.5 py-1 rounded-full uppercase tracking-wider font-black shadow-sm">
                            Ruang Kelas Memadai
                          </span>
                        )}
                      </div>
                    </td>
                  </tr>

                  {/* BARIS 2: RUSAK RINGAN */}
                  <tr className={`${bgRow} hover:bg-cyan-50/30 transition-colors`}>
                    <td className="border border-gray-200 p-2 text-left pl-4 font-semibold text-lime-600">Rusak Ringan</td>
                    <td className="border border-gray-200 p-2 font-bold text-gray-600">
                      <button
                        onClick={() => handleBukaRincianSekolah(row.key, row.jenjang, 'RR')}
                        disabled={row.rr === 0}
                        className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg hover:bg-lime-50 hover:text-lime-700 transition-colors disabled:opacity-40 disabled:cursor-not-allowed group"
                        title={`Lihat sekolah ${row.jenjang} dengan ruang kelas Rusak Ringan`}
                      >
                        <span className="group-hover:underline">{row.rr.toLocaleString()}</span>
                        {row.rr > 0 && <Eye size={12} className="opacity-40 group-hover:opacity-100 text-lime-600" />}
                      </button>
                    </td>
                  </tr>

                  {/* BARIS 3: RUSAK SEDANG */}
                  <tr className={`${bgRow} hover:bg-cyan-50/30 transition-colors`}>
                    <td className="border border-gray-200 p-2 text-left pl-4 font-semibold text-amber-600">Rusak Sedang</td>
                    <td className="border border-gray-200 p-2 font-bold text-gray-600">
                      <button
                        onClick={() => handleBukaRincianSekolah(row.key, row.jenjang, 'RS')}
                        disabled={row.rs === 0}
                        className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg hover:bg-amber-50 hover:text-amber-700 transition-colors disabled:opacity-40 disabled:cursor-not-allowed group"
                        title={`Lihat sekolah ${row.jenjang} dengan ruang kelas Rusak Sedang`}
                      >
                        <span className="group-hover:underline">{row.rs.toLocaleString()}</span>
                        {row.rs > 0 && <Eye size={12} className="opacity-40 group-hover:opacity-100 text-amber-600" />}
                      </button>
                    </td>
                    
                    <td className="border border-gray-200 p-2 font-bold text-red-700 bg-red-50/30" rowSpan={2}>
                      <button
                        onClick={() => handleBukaRincianSekolah(row.key, row.jenjang, 'TIDAK_LAYAK')}
                        disabled={tidakLayak === 0}
                        className="flex flex-col items-center w-full py-1 rounded-xl hover:bg-red-100/60 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                        title={`Lihat sekolah ${row.jenjang} dengan ruang Tidak Layak`}
                      >
                        <span className="text-lg">{tidakLayak.toLocaleString()}</span>
                        <span className="text-[9px] uppercase text-red-500 font-black tracking-wider">Tidak Layak</span>
                      </button>
                    </td>
                  </tr>

                  {/* BARIS 4: RUSAK BERAT */}
                  <tr className={`${bgRow} hover:bg-cyan-50/30 transition-colors`}>
                    <td className="border border-gray-200 p-2 text-left pl-4 font-semibold text-rose-600">Rusak Berat</td>
                    <td className="border border-gray-200 p-2 font-bold text-gray-600">
                      <button
                        onClick={() => handleBukaRincianSekolah(row.key, row.jenjang, 'RB')}
                        disabled={row.rb === 0}
                        className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg hover:bg-rose-50 hover:text-rose-700 transition-colors disabled:opacity-40 disabled:cursor-not-allowed group"
                        title={`Lihat sekolah ${row.jenjang} dengan ruang kelas Rusak Berat`}
                      >
                        <span className="group-hover:underline">{row.rb.toLocaleString()}</span>
                        {row.rb > 0 && <Eye size={12} className="opacity-40 group-hover:opacity-100 text-rose-600" />}
                      </button>
                    </td>
                  </tr>
                </React.Fragment>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* ===================================================================== */}
      {/* MODAL RINCIAN NAMA SEKOLAH PER JENJANG & KONDISI RUANG KELAS          */}
      {/* ===================================================================== */}
      {modalOpen && createPortal(
        <div 
          className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 animate-in fade-in duration-200"
          onClick={() => setModalOpen(false)}
        >
          <div 
            className="bg-white w-full max-w-7xl h-[90vh] rounded-3xl shadow-2xl flex flex-col overflow-hidden animate-in zoom-in-95 duration-300"
            onClick={(e) => e.stopPropagation()}
          >
            {/* HEADER MODAL */}
            <div className="bg-amber-600 px-6 py-5 flex items-center justify-between shrink-0">
              <div className="flex items-center gap-3 text-white">
                <div className="bg-white/20 p-2 rounded-xl"><School size={24} /></div>
                <div>
                  <h2 className="text-lg md:text-xl font-black uppercase tracking-tighter leading-none">
                    Rincian Kondisi Ruang Kelas — Jenjang {modalJenjangLabel}
                  </h2>
                  <p className="text-amber-100 text-xs font-bold uppercase tracking-widest mt-1 flex flex-wrap gap-2">
                    <span>{filterWilayah === 'SEMUA' ? 'Provinsi Kalimantan Barat' : (filterWilayah === 'PONTIANAK' || filterWilayah === 'SINGKAWANG' ? `Kota ${filterWilayah}` : `Kab. ${filterWilayah}`)}</span>
                    <span>•</span>
                    <span>Tahun Data {selectedYear}</span>
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-3">
                <button
                  onClick={downloadExcelModalSekolah}
                  disabled={dataSekolahModal.length === 0}
                  className="flex items-center gap-2 bg-emerald-500 hover:bg-emerald-600 disabled:opacity-50 text-white px-4 py-2 rounded-xl font-black text-xs uppercase shadow-md transition-all active:scale-95 border border-emerald-400"
                >
                  <Download size={14} /> Unduh Excel
                </button>
                <button
                  onClick={() => setModalOpen(false)}
                  className="p-2 bg-amber-800 hover:bg-red-500 text-white rounded-xl transition-colors"
                >
                  <X size={24} />
                </button>
              </div>
            </div>

            {/* TAB PILL FILTER KONDISI */}
            <div className="bg-amber-50/70 px-6 py-3 flex items-center gap-2 overflow-x-auto border-b border-amber-100 shrink-0">
              {KONDISI_OPTIONS.map(opt => (
                <button
                  key={opt.key}
                  onClick={() => setModalKondisi(opt.key)}
                  className={`px-4 py-2 rounded-xl font-black uppercase text-[10px] md:text-xs transition-all whitespace-nowrap border ${
                    modalKondisi === opt.key
                      ? `${opt.activeClass} shadow-md`
                      : 'bg-white text-gray-500 border-gray-200 hover:bg-gray-100'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {/* FILTER BAR MODAL */}
            <div className="bg-white px-6 py-4 border-b border-gray-200 flex flex-wrap gap-3 items-center shrink-0 shadow-sm z-10">
              <div className="relative flex-1 min-w-[240px]">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" size={18} />
                <input
                  type="text"
                  placeholder="Cari Nama Sekolah, NPSN, atau Kecamatan..."
                  value={modalSearch}
                  onChange={(e) => setModalSearch(e.target.value)}
                  className="w-full pl-10 pr-4 py-2.5 rounded-xl border border-gray-200 outline-none focus:border-amber-500 focus:ring-2 focus:ring-amber-200 font-bold text-xs md:text-sm text-gray-700"
                />
              </div>

              <div className="flex items-center bg-white border border-gray-200 rounded-xl px-3 py-2 shadow-sm">
                <MapPin size={16} className="text-gray-400 mr-2 shrink-0" />
                <select
                  value={modalWilayahFilter}
                  onChange={(e) => setModalWilayahFilter(e.target.value)}
                  className="bg-transparent text-xs font-black uppercase text-gray-700 outline-none cursor-pointer max-w-[200px]"
                >
                  <option value="SEMUA">
                    {filterWilayah === 'SEMUA' ? 'Semua Kabupaten/Kota' : 'Semua Kecamatan'}
                  </option>
                  {modalWilayahOptions.map(w => (
                    <option key={w} value={w}>{w}</option>
                  ))}
                </select>
              </div>

              <div className="flex items-center bg-white border border-gray-200 rounded-xl px-3 py-2 shadow-sm">
                <Building2 size={16} className="text-gray-400 mr-2 shrink-0" />
                <select
                  value={modalStatusFilter}
                  onChange={(e) => setModalStatusFilter(e.target.value)}
                  className="bg-transparent text-xs font-black uppercase text-gray-700 outline-none cursor-pointer pr-1"
                >
                  <option value="SEMUA">Semua Status</option>
                  <option value="NEGERI">Negeri</option>
                  <option value="SWASTA">Swasta</option>
                </select>
              </div>
            </div>

            {/* TABEL RINCIAN PER SEKOLAH */}
            <div className="flex-1 overflow-auto bg-gray-50/50 p-4 custom-scrollbar">
              <table className="w-full text-center border-separate border-spacing-y-2">
                <thead className="sticky top-0 bg-white z-10 shadow-sm rounded-xl">
                  <tr className="text-[10px] font-black uppercase text-gray-500 whitespace-nowrap">
                    <th className="px-3 py-3 text-center rounded-l-xl w-12">No</th>
                    <th className="px-3 py-3 text-left">NPSN</th>
                    <th className="px-3 py-3 text-left">Nama Sekolah</th>
                    {filterWilayah === 'SEMUA' && <th className="px-3 py-3 text-left">Kab/Kota</th>}
                    <th className="px-3 py-3 text-left">Kecamatan</th>
                    <th className="px-2 py-3 text-cyan-800">Jenjang</th>
                    <th className="px-2 py-3 text-orange-600">Status</th>
                    <th className="px-2 py-3 text-gray-700">Rombel</th>
                    <th className="px-2 py-3 text-indigo-700">Total Kls</th>
                    <th className={`px-2 py-3 text-emerald-700 ${modalKondisi === 'BAIK' ? 'bg-emerald-100 rounded-lg' : ''}`}>Baik</th>
                    <th className={`px-2 py-3 text-lime-700 ${modalKondisi === 'RR' ? 'bg-lime-100 rounded-lg' : ''}`}>R. Ringan</th>
                    <th className={`px-2 py-3 text-amber-700 ${modalKondisi === 'RS' ? 'bg-amber-100 rounded-lg' : ''}`}>R. Sedang</th>
                    <th className={`px-2 py-3 text-rose-700 ${modalKondisi === 'RB' ? 'bg-rose-100 rounded-lg' : ''}`}>R. Berat</th>
                    <th className={`px-2 py-3 text-blue-700 ${modalKondisi === 'LAYAK' ? 'bg-blue-100 rounded-lg' : ''}`}>Layak</th>
                    <th className={`px-2 py-3 text-red-700 ${modalKondisi === 'TIDAK_LAYAK' ? 'bg-red-100 rounded-lg' : ''}`}>Tdk Layak</th>
                    <th className="px-3 py-3 rounded-r-xl text-gray-700">Selisih</th>
                  </tr>
                </thead>
                <tbody>
                  {currentModalRows.map((row, idx) => (
                    <tr key={`${row.npsn}-${idx}`} className="bg-white shadow-sm hover:shadow-md transition-all whitespace-nowrap text-xs">
                      <td className="px-3 py-3 text-center font-bold text-gray-400 rounded-l-2xl border-y border-l border-gray-100">
                        {startIndex + idx + 1}
                      </td>
                      <td className="px-3 py-3 font-mono text-gray-500 text-left border-y border-gray-100">{row.npsn}</td>
                      <td className="px-3 py-3 font-black text-gray-800 uppercase text-left border-y border-gray-100">{row.nama_sekolah}</td>
                      {filterWilayah === 'SEMUA' && (
                        <td className="px-3 py-3 font-bold text-gray-600 text-left border-y border-gray-100 uppercase">{row.kabupaten}</td>
                      )}
                      <td className="px-3 py-3 font-bold text-gray-500 text-left border-y border-gray-100 uppercase">{row.kecamatan}</td>
                      <td className="px-2 py-3 font-black text-cyan-800 border-y border-gray-100 uppercase">{row.jenjang}</td>
                      <td className="px-2 py-3 font-bold text-orange-600 border-y border-gray-100 uppercase">{row.status}</td>
                      <td className="px-2 py-3 font-bold text-gray-700 border-y border-gray-100">{row.rombel.toLocaleString()}</td>
                      <td className="px-2 py-3 font-bold text-indigo-700 border-y border-gray-100 bg-indigo-50/30">{row.total_kelas.toLocaleString()}</td>
                      <td className={`px-2 py-3 font-bold text-emerald-700 border-y border-gray-100 ${modalKondisi === 'BAIK' ? 'bg-emerald-100/70' : 'bg-emerald-50/20'}`}>{row.baik.toLocaleString()}</td>
                      <td className={`px-2 py-3 font-bold text-lime-700 border-y border-gray-100 ${modalKondisi === 'RR' ? 'bg-lime-100/70' : 'bg-lime-50/20'}`}>{row.rr.toLocaleString()}</td>
                      <td className={`px-2 py-3 font-bold text-amber-700 border-y border-gray-100 ${modalKondisi === 'RS' ? 'bg-amber-100/70' : 'bg-amber-50/20'}`}>{row.rs.toLocaleString()}</td>
                      <td className={`px-2 py-3 font-bold text-rose-700 border-y border-gray-100 ${modalKondisi === 'RB' ? 'bg-rose-100/70' : 'bg-rose-50/20'}`}>{row.rb.toLocaleString()}</td>
                      <td className={`px-2 py-3 font-bold text-blue-700 border-y border-gray-100 ${modalKondisi === 'LAYAK' ? 'bg-blue-100/70' : 'bg-blue-50/20'}`}>{row.layak.toLocaleString()}</td>
                      <td className={`px-2 py-3 font-bold text-red-700 border-y border-gray-100 ${modalKondisi === 'TIDAK_LAYAK' ? 'bg-red-100/70' : 'bg-red-50/20'}`}>{row.tidak_layak.toLocaleString()}</td>
                      <td className={`px-3 py-3 font-black border-y border-r border-gray-100 rounded-r-2xl ${row.selisih < 0 ? 'text-red-600 bg-red-50/40' : 'text-emerald-600 bg-emerald-50/40'}`}>
                        {row.selisih.toLocaleString()}
                      </td>
                    </tr>
                  ))}
                </tbody>

                {dataSekolahModal.length > 0 && (
                  <tfoot className="sticky bottom-0 z-10 shadow-[0_-4px_10px_rgba(0,0,0,0.04)] text-xs">
                    <tr className="bg-amber-50 text-center font-black uppercase border-t-2 border-amber-200 whitespace-nowrap">
                      <td colSpan={filterWilayah === 'SEMUA' ? 7 : 6} className="px-4 py-4 text-left rounded-l-2xl border-y border-l border-amber-200 text-amber-950">
                        TOTAL DARI {dataSekolahModal.length.toLocaleString()} SEKOLAH
                      </td>
                      <td className="px-2 py-4 text-gray-800 border-y border-amber-200">{totalsModal.rombel.toLocaleString()}</td>
                      <td className="px-2 py-4 text-indigo-800 border-y border-amber-200">{totalsModal.total_kelas.toLocaleString()}</td>
                      <td className="px-2 py-4 text-emerald-800 border-y border-amber-200">{totalsModal.baik.toLocaleString()}</td>
                      <td className="px-2 py-4 text-lime-800 border-y border-amber-200">{totalsModal.rr.toLocaleString()}</td>
                      <td className="px-2 py-4 text-amber-800 border-y border-amber-200">{totalsModal.rs.toLocaleString()}</td>
                      <td className="px-2 py-4 text-rose-800 border-y border-amber-200">{totalsModal.rb.toLocaleString()}</td>
                      <td className="px-2 py-4 text-blue-800 border-y border-amber-200">{totalsModal.layak.toLocaleString()}</td>
                      <td className="px-2 py-4 text-red-800 border-y border-amber-200">{totalsModal.tidak_layak.toLocaleString()}</td>
                      <td className={`px-3 py-4 border-y border-r border-amber-200 rounded-r-2xl ${(totalsModal.layak - totalsModal.rombel) < 0 ? 'text-red-700' : 'text-emerald-700'}`}>
                        {(totalsModal.layak - totalsModal.rombel).toLocaleString()}
                      </td>
                    </tr>
                  </tfoot>
                )}
              </table>

              {dataSekolahModal.length === 0 && (
                <div className="py-20 flex flex-col items-center opacity-30 text-gray-500">
                  <Search size={64} className="mb-4" />
                  <p className="font-black uppercase tracking-widest text-xl">Tidak Ada Data Sekolah</p>
                </div>
              )}
            </div>

            {/* FOOTER & PAGINATION MODAL */}
            <div className="bg-white p-4 border-t border-gray-200 flex items-center justify-between shrink-0 rounded-b-3xl">
              <div className="flex flex-col">
                <p className="text-xs font-bold text-gray-500">
                  Menampilkan <span className="text-gray-800">{dataSekolahModal.length === 0 ? 0 : startIndex + 1}</span> - <span className="text-gray-800">{Math.min(startIndex + rowsPerPage, dataSekolahModal.length)}</span> dari <span className="text-amber-700 font-black">{dataSekolahModal.length.toLocaleString()}</span> sekolah
                </p>
                <p className="text-[10px] font-bold italic text-gray-400 mt-1">
                  *Saat filter kondisi dipilih, sekolah diurutkan dari jumlah ruangan terbanyak pada kondisi tersebut.
                </p>
              </div>
              
              <div className="flex items-center gap-2">
                <button
                  disabled={currentPage === 1}
                  onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                  className="p-2 rounded-xl bg-gray-50 border border-gray-200 hover:bg-amber-50 disabled:opacity-50 transition-colors"
                >
                  <ChevronLeft size={16} />
                </button>
                <span className="text-xs font-black text-gray-600 px-2">Hal {currentPage} / {totalPages}</span>
                <button
                  disabled={currentPage === totalPages || dataSekolahModal.length === 0}
                  onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                  className="p-2 rounded-xl bg-gray-50 border border-gray-200 hover:bg-amber-50 disabled:opacity-50 transition-colors"
                >
                  <ChevronRight size={16} />
                </button>
              </div>
            </div>
          </div>
        </div>,
        document.body
      )}
    </div>
  );
}
