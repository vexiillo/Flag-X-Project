// =============================================================================
// LIBRARY NOTES — daftar yang kamu setor sendiri untuk tombol ℹ️
// =============================================================================
// Nilai yang boleh dipakai di tiap entri:
//   true                         -> pakai kalimat default (sudah ada terjemahan EN & ID)
//   "teks kustom"                -> satu kalimat untuk semua bahasa
//   { en: "...", id: "..." }     -> kalimat kustom per bahasa (fallback ke en)
//   false / hapus barisnya       -> tombol ℹ️ tidak muncul
//
// Nama negara & nama tipe harus PERSIS sama dengan yang ada di data
// (contoh: country: "Algeria", type: "Provinces").
// =============================================================================

// 1) Tombol ℹ️ di sebelah judul tipe di halaman Library (mis. "Provinces").
//    Subdivisions & Territories -> { Negara: { Tipe: nilai } }
//    Historical (tidak punya judul tipe) -> { Negara: nilai }, tombol muncul di
//    sebelah judul halaman ("Japan Historical Flags").
export const libraryNotes = {
  subdivisions: {
    Azerbaijan: { "Independent City": { skipped: ["Khankendi"], reason: "outdated" } },
    Bahamas: { District: { skipped: ["Sweeting's Cay"], reason: "new" } },
  },    
  territories: {
   // Azerbaijan: { "Nakhchivan Districts": true },
  },
  historical: {
  Japan: true,
  },
};

// 2) Tombol ℹ️ di layar pilih negara (Subdivisions / Territories / Historical).
//    Isi dua daftar per kategori (nama negara bebas ditulis, hanya dipakai sebagai teks):
//      noDesign  -> negara yang datanya ada, tapi SEMUA desain benderanya kosong
//                   (sehingga dihapus / tidak tampil di daftar negara)
//      noEntries -> negara yang memang tidak punya subdivisi / wilayah / bendera bersejarah
//    Tombol ℹ️ muncul kalau salah satu daftar berisi. Kalau keduanya kosong, tidak muncul.
//    Opsional: noDesignText / noEntriesText untuk kalimat kustom (string atau { en, id }).
//    Di kalimat kustom, tulis {countries} untuk menyisipkan daftar nama negara.
export const countrySelectionNotes = {
  subdivisions: {
    noDesign: [],
    noEntries: [],
  },
  territories: {
    noDesign: [],   
    noEntries: [],              // mis. ["Vatican City", "Monaco"]
    // noDesignText: { en: "Flags for {countries} are not listed yet.", id: "Bendera {countries} belum ditampilkan." },
  },
  historical: {
    noDesign: [],
    noEntries: [],
  },
};
