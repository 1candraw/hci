const quotationRepo = require('../repositories/quotation.repository');
const alatBeratRepo = require('../repositories/alatBerat.repository');
const auditLogService = require('../services/auditlog.service');

const createQuotation = async (req, res) => {
  try {
    // 1. Ambil ID Customer dari token JWT yang sedang login
    const customer_id = req.user.id; 
    
    // 2. Tangkap data dari form React
    const { alat_berat_id, sumber_pesanan, saw_result_id, metode_pembayaran, catatan } = req.body;

    // Validasi ketersediaan stok
    const unit = await alatBeratRepo.findById(alat_berat_id);
    if (!unit) {
      return res.status(404).json({ message: 'Unit alat berat tidak ditemukan' });
    }
    const unitStock = unit.stok !== undefined ? unit.stok : (unit.stock || 0);
    if (unitStock <= 0) {
      return res.status(400).json({ message: 'Stok unit tidak mencukupi. Unit ini sedang habis.' });
    }

    // 3. Generate Nomor Pemesanan Unik ala Enterprise (Contoh: PO-202607-A8F2)
    const date = new Date();
    const yearMonth = `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, '0')}`;
    const randomStr = Math.random().toString(36).substring(2, 6).toUpperCase();
    const nomor_pemesanan = `PO-${yearMonth}-${randomStr}`;

    // 4. Susun data untuk dilempar ke Repository
    const newQuotation = {
      nomor_pemesanan,
      customer_id,
      alat_berat_id,
      sumber_pesanan,
      saw_result_id,
      metode_pembayaran,
      catatan
    };

    // 5. Simpan ke database
    const insertId = await quotationRepo.create(newQuotation);

    res.status(201).json({
      message: 'Pemesanan berhasil diajukan',
      data: { id: insertId, nomor_pemesanan }
    });

  } catch (error) {
    console.error('Error createQuotation:', error);
    res.status(500).json({ message: 'Gagal mengajukan pemesanan', error: error.message });
  }
};

//Fungsi untuk mengambil semua data (untuk tabel Transaksi)
const getAllQuotations = async (req, res) => {
  try {
    const quotations = await quotationRepo.getAll();
    res.status(200).json(quotations);
  } catch (error) {
    console.error('Error getAllQuotations:', error);
    res.status(500).json({ message: 'Gagal mengambil data transaksi', error: error.message });
  }
};

//Fungsi untuk mengambil 1 spesifik data (untuk halaman Detail)
const getById = async (req, res) => {
  try {
    const id = req.params.id;
    const quotation = await quotationRepo.getById(id);

    if (!quotation) {
      return res.status(404).json({ message: 'Data pesanan tidak ditemukan' });
    }

    res.status(200).json(quotation);
  } catch (error) {
    console.error('Error getById:', error);
    res.status(500).json({ message: 'Terjadi kesalahan saat mengambil detail', error: error.message });
  }
};

//Fungsi untuk menangani request dari form Sales
const submitPenawaran = async (req, res) => {

  console.log("=== API SUBMIT PENAWARAN TERPANGGIL ===");
  console.log("Data diterima:", req.body);
  try {
    const id = req.params.id; // ID pesanan dari URL
    const sales_id = req.user.id; // ID Sales yang sedang login (dari token)
    
    const { harga_penawaran, ongkos_kirim, diskon } = req.body;

    // Validasi terhadap Harga Patokan Katalog
    const existing = await quotationRepo.getById(id);
    if (!existing) {
      return res.status(404).json({ message: 'Data pesanan tidak ditemukan' });
    }
    const hargaPatokan = Number(existing.harga_unit) || 0;
    if (hargaPatokan > 0) {
      if (Number(harga_penawaran || 0) < hargaPatokan) {
        return res.status(400).json({ message: 'Nominal harga unit tidak boleh di bawah harga standar' });
      }
      if (Number(diskon || 0) > hargaPatokan * 0.10) {
        return res.status(400).json({ message: 'Nominal diskon tidak boleh melebihi 10 %' });
      }
    }

    // Susun data untuk dikirim ke Repository
    const updateData = {
      harga_penawaran: harga_penawaran || 0,
      ongkos_kirim: ongkos_kirim || 0,
      diskon: diskon || 0,
      sales_id: sales_id
    };

    const affectedRows = await quotationRepo.updatePenawaran(id, updateData);

    if (affectedRows === 0) {
      return res.status(404).json({ message: 'Data pesanan tidak ditemukan atau gagal diupdate' });
    }

    res.status(200).json({ message: 'Penawaran berhasil diajukan ke Manager!' });
  } catch (error) {
    console.error('Error submitPenawaran:', error);
    res.status(500).json({ message: 'Terjadi kesalahan saat menyimpan penawaran', error: error.message });
  }
};

//Fungsi untuk Manager menyetujui atau menolak pesanan
const reviewPenawaran = async (req, res) => {
  try {
    const id = req.params.id;
    const manager_id = req.user.id; // Ambil ID Manager dari token
    const { action } = req.body; // Isinya nanti 'approve' atau 'reject'
    const rejectionReason = (req.body.rejection_reason || req.body.reason || req.body.alasan || '').trim();

    // Tentukan status berdasarkan aksi Manager
    let statusFinal = '';
    if (action === 'approve') {
      statusFinal = 'APPROVED';
    } else if (action === 'reject') {
      statusFinal = 'REJECTED';
      if (!rejectionReason) {
        return res.status(400).json({ message: 'Alasan penolakan wajib diisi' });
      }
    } else {
      return res.status(400).json({ message: 'Aksi tidak valid' });
    }

    // Pengecekan stok jika disetujui (Approval)
    const quotation = await quotationRepo.getById(id);
    if (!quotation) {
      return res.status(404).json({ message: 'Data pesanan tidak ditemukan' });
    }

    if (action === 'approve') {
      const unit = await alatBeratRepo.findById(quotation.alat_berat_id);
      const unitStock = unit ? (unit.stok !== undefined ? unit.stok : (unit.stock || 0)) : 0;
      if (unitStock <= 0) {
        return res.status(400).json({ message: 'Stok unit tidak mencukupi' });
      }
    }

    const affectedRows = await quotationRepo.updateStatusManager(
      id,
      statusFinal,
      manager_id,
      action === 'reject' ? rejectionReason : null
    );

    if (affectedRows === 0) {
      return res.status(404).json({ message: 'Data pesanan tidak ditemukan' });
    }

    if (req.user?.id) {
      const logDesc = action === 'reject'
        ? `Manager menolak penawaran pesanan #${quotation.nomor_pemesanan || id}. Alasan: ${rejectionReason}`
        : `Manager menyetujui penawaran pesanan #${quotation.nomor_pemesanan || id}`;
      await auditLogService.logActivity(
        req.user.id,
        'UPDATE',
        'quotations',
        id,
        logDesc
      );
    }

    res.status(200).json({ message: `Pesanan berhasil di-${action}!` });
  } catch (error) {
    console.error('Error reviewPenawaran:', error);
    res.status(500).json({ message: 'Terjadi kesalahan saat memproses review', error: error.message });
  }
};

// Fungsi update status pesanan dengan Auto-Deduct Stock
const updateStatusPesanan = async (req, res) => {
  try {
    const id = req.params.id;
    const { status } = req.body;

    const quotation = await quotationRepo.getById(id);
    if (!quotation) {
      return res.status(404).json({ message: 'Data pesanan tidak ditemukan' });
    }

    // Auto-Deduct Stock saat Verifikasi DP disetujui Manager (PROSES_OPERASIONAL) atau saat PENGIRIMAN
    const postDeductStatuses = ['PROSES_OPERASIONAL', 'SIAP_KIRIM', 'PENGIRIMAN', 'SELESAI'];
    const willTriggerDeduction = (status === 'PROSES_OPERASIONAL' || status === 'PENGIRIMAN') && !postDeductStatuses.includes(quotation.status);

    if (willTriggerDeduction) {
      const unit = await alatBeratRepo.findById(quotation.alat_berat_id);
      const unitStock = unit ? (unit.stok !== undefined ? unit.stok : (unit.stock || 0)) : 0;
      if (unitStock <= 0) {
        return res.status(400).json({ message: 'Stok unit tidak mencukupi' });
      }

      // Kurangi stok unit sebanyak 1
      const deducted = await alatBeratRepo.deductStock(quotation.alat_berat_id, 1);
      if (deducted === 0) {
        return res.status(400).json({ message: 'Stok unit tidak mencukupi' });
      }

      if (req.user?.id) {
        await auditLogService.logActivity(
          req.user.id,
          'UPDATE',
          'alat_berat',
          quotation.alat_berat_id,
          `Pengurangan stok otomatis (1 unit) untuk pesanan #${quotation.nomor_pemesanan || id} (Status pesanan berubah ke ${status})`
        );
      }
    }

    const affectedRows = await quotationRepo.updateStatus(id, status);
    if (affectedRows === 0) {
      return res.status(404).json({ message: 'Data pesanan tidak ditemukan' });
    }

    res.status(200).json({ message: `Status berhasil diubah menjadi ${status}` });
  } catch (error) {
    console.error('Error updateStatusPesanan:', error);
    res.status(500).json({ message: 'Terjadi kesalahan server', error: error.message });
  }
};

// Submit checklist PDI oleh Operasional
const submitChecklistPDI = async (req, res) => {
  try {
    const id = req.params.id;
    const operatorId = req.user.id;
    const checklistData = req.body;

    // 1. Simpan data PDI ke tabel unit_checklists
    await quotationRepo.submitPDI(id, operatorId, checklistData);

    // 2. Ubah status pesanan menjadi SIAP_KIRIM
    await quotationRepo.updateStatus(id, 'SIAP_KIRIM');

    res.status(200).json({ message: 'PDI selesai, Unit Siap Dikirim!' });
  } catch (error) {
    console.error('Error submitChecklistPDI:', error);
    res.status(500).json({ message: 'Terjadi kesalahan server', error: error.message });
  }
};

// Create Delivery Order
const createDeliveryOrder = async (req, res) => {
  try {
    const id = req.params.id;
    const deliveryData = req.body; 

    const quotation = await quotationRepo.getById(id);
    if (!quotation) {
      return res.status(404).json({ message: 'Data pesanan tidak ditemukan' });
    }

    // Pastikan stok dikurangi jika belum pernah dipotong sebelumnya
    const postDeductStatuses = ['PROSES_OPERASIONAL', 'SIAP_KIRIM', 'PENGIRIMAN', 'SELESAI'];
    if (!postDeductStatuses.includes(quotation.status)) {
      const unit = await alatBeratRepo.findById(quotation.alat_berat_id);
      const unitStock = unit ? (unit.stok !== undefined ? unit.stok : (unit.stock || 0)) : 0;
      if (unitStock <= 0) {
        return res.status(400).json({ message: 'Stok unit tidak mencukupi' });
      }
      await alatBeratRepo.deductStock(quotation.alat_berat_id, 1);
    }

    // 1. Simpan data pengiriman
    await quotationRepo.submitDeliveryOrder(id, deliveryData);

    // 2. Ubah status menjadi PENGIRIMAN
    await quotationRepo.updateStatus(id, 'PENGIRIMAN');

    res.status(200).json({ message: 'Surat Jalan berhasil diterbitkan, Unit dalam perjalanan!' });
  } catch (error) {
    console.error('Error createDeliveryOrder:', error);
    res.status(500).json({ message: 'Terjadi kesalahan server', error: error.message });
  }
};

// Konfirmasi penerimaan unit
const receiveUnit = async (req, res) => {
  try {
    const id = req.params.id;
    await quotationRepo.confirmDelivery(id);
    res.status(200).json({ message: 'Unit berhasil diterima. Status menjadi SELESAI.' });
  } catch (error) {
    console.error('Error receiveUnit:', error);
    res.status(500).json({ message: 'Terjadi kesalahan server', error: error.message });
  }
};

// ★ GUEST RFQ: Endpoint publik tanpa token JWT
const createGuestQuotation = async (req, res) => {
  try {
    const { alat_berat_id, metode_pembayaran, guest_name, guest_company, guest_phone, guest_email, guest_location } = req.body;

    // Validasi field wajib
    if (!alat_berat_id || !guest_name || !guest_company || !guest_phone || !guest_email) {
      return res.status(400).json({ message: 'Field wajib: alat_berat_id, guest_name, guest_company, guest_phone, guest_email' });
    }

    // Validasi ketersediaan stok
    const unit = await alatBeratRepo.findById(alat_berat_id);
    if (!unit) {
      return res.status(404).json({ message: 'Unit alat berat tidak ditemukan' });
    }
    const unitStock = unit.stok !== undefined ? unit.stok : (unit.stock || 0);
    if (unitStock <= 0) {
      return res.status(400).json({ message: 'Stok unit tidak mencukupi. Unit ini sedang habis.' });
    }

    // Generate nomor RFQ format HC-YYYYMM-XXXX
    const date = new Date();
    const yearMonth = `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, '0')}`;
    const randomStr = Math.random().toString(36).substring(2, 6).toUpperCase();
    const nomor_pemesanan = `HC-${yearMonth}-${randomStr}`;

    const newGuest = {
      nomor_pemesanan,
      alat_berat_id,
      metode_pembayaran: metode_pembayaran || 'cash',
      guest_name,
      guest_company,
      guest_phone,
      guest_email,
      guest_location: guest_location || null,
    };

    const insertId = await quotationRepo.createGuest(newGuest);

    res.status(201).json({
      message: 'RFQ berhasil diajukan! Simpan nomor tracking Anda.',
      data: { id: insertId, nomor_pemesanan }
    });
  } catch (error) {
    console.error('Error createGuestQuotation:', error);
    res.status(500).json({ message: 'Gagal mengajukan RFQ', error: error.message });
  }
};

// ★ TRACKING PUBLIK: Cek status pesanan tanpa login
const trackQuotation = async (req, res) => {
  try {
    const { nomor } = req.params;
    if (!nomor) return res.status(400).json({ message: 'Nomor pesanan wajib diisi' });

    const quotation = await quotationRepo.getByNomor(nomor.trim().toUpperCase());
    if (!quotation) {
      return res.status(404).json({ message: 'Nomor pesanan tidak ditemukan. Pastikan nomor yang Anda masukkan benar.' });
    }

    // Map status ke step index (0-based) untuk visual stepper
    const STATUS_STEP_MAP = {
      'PENDING':              0,
      'MENUNGGU_APPROVAL':    1,
      'APPROVED':             1,
      'REJECTED':             1,
      'DP_DIBAYAR':           2,
      'PEMBAYARAN_DITOLAK':   2,
      'VERIFIKASI_DP_SALES':  2,
      'PROSES_OPERASIONAL':   3,
      'SIAP_KIRIM':           3,
      'PENGIRIMAN':           4,
      'SELESAI':              5,
    };

    const stepIndex = STATUS_STEP_MAP[quotation.status] ?? 0;

    // Hitung total jika sudah ada penawaran
    const totalAkhir = quotation.harga_penawaran
      ? Number(quotation.harga_penawaran) + Number(quotation.ongkos_kirim || 0) - Number(quotation.diskon || 0)
      : null;

    res.status(200).json({
      ...quotation,
      step_index: stepIndex,
      total_akhir: totalAkhir,
    });
  } catch (error) {
    console.error('Error trackQuotation:', error);
    res.status(500).json({ message: 'Terjadi kesalahan saat melacak pesanan', error: error.message });
  }
};

// ★ BUKTI BAYAR DP: Upload slip dan data rekening pengirim (support ID atau nomor_pemesanan)
const uploadDPProof = async (req, res) => {
  try {
    const { identifier } = req.params;
    const { bank_name, account_number, account_name, amount } = req.body;

    if (!req.file) {
      return res.status(400).json({ success: false, message: 'Harap lampirkan file bukti transfer (foto/PDF).' });
    }
    const proof_url = `${req.protocol}://${req.get('host')}/uploads/${req.file.filename}`;

    const quotation = await quotationRepo.getByNomor(identifier);
    if (!quotation) {
      return res.status(404).json({ success: false, message: 'Pesanan tidak ditemukan' });
    }

    // Upload hanya boleh saat menunggu pembayaran atau setelah pembayaran ditolak (upload ulang)
    if (!['APPROVED', 'PEMBAYARAN_DITOLAK'].includes(quotation.status)) {
      return res.status(400).json({ success: false, message: 'Pesanan ini tidak sedang menunggu bukti pembayaran.' });
    }

    // Hitung nominal otomatis jika amount tidak dikirim (20% untuk kredit, 100% untuk cash)
    const totalAkhir = quotation.harga_penawaran 
      ? Number(quotation.harga_penawaran) + Number(quotation.ongkos_kirim || 0) - Number(quotation.diskon || 0)
      : 0;
    const isCredit = (quotation.metode_pembayaran === 'credit' || quotation.metode_pembayaran === 'kredit' || quotation.metode_pembayaran === 'leasing');
    const defaultAmount = isCredit ? Math.round(totalAkhir * 0.2) : totalAkhir;
    const targetAmount = amount ? Number(amount) : defaultAmount;

    const dpData = {
      bank_name: bank_name || req.body.bank,
      account_number: account_number || req.body.no_rek,
      account_name: account_name || req.body.nama_pemilik || quotation.guest_name || quotation.nama_customer || '-',
      proof_url: proof_url,
      amount: targetAmount,
    };

    const affected = await quotationRepo.saveDPPayment(identifier, dpData);
    if (affected === 0) {
      return res.status(404).json({ success: false, message: 'Gagal memperbarui data pembayaran' });
    }

    res.status(200).json({
      success: true,
      message: 'Bukti pembayaran berhasil dikirim! Tim Sales kami akan memverifikasi pembayaran Anda.',
      data: {
        ...dpData,
        status: 'DP_DIBAYAR'
      }
    });
  } catch (error) {
    console.error('Error uploadDPProof:', error);
    res.status(500).json({ success: false, message: 'Terjadi kesalahan saat memproses bukti pembayaran', error: error.message });
  }
};

// ★ SALES TOLAK PEMBAYARAN: wajib menyertakan alasan, customer dapat upload ulang bukti
const rejectPayment = async (req, res) => {
  try {
    const id = req.params.id;
    const reason = (req.body.reason || '').trim();

    if (!reason) {
      return res.status(400).json({ message: 'Alasan penolakan pembayaran wajib diisi' });
    }

    const quotation = await quotationRepo.getById(id);
    if (!quotation) {
      return res.status(404).json({ message: 'Data pesanan tidak ditemukan' });
    }
    if (quotation.status !== 'DP_DIBAYAR') {
      return res.status(400).json({ message: 'Pembayaran hanya dapat ditolak saat status menunggu verifikasi' });
    }

    const affected = await quotationRepo.rejectPayment(id, reason);
    if (affected === 0) {
      return res.status(404).json({ message: 'Gagal menolak pembayaran' });
    }

    if (req.user?.id) {
      await auditLogService.logActivity(
        req.user.id,
        'UPDATE',
        'quotations',
        id,
        `Sales menolak pembayaran pesanan #${quotation.nomor_pemesanan || id}. Alasan: ${reason}`
      );
    }

    res.status(200).json({ message: 'Pembayaran berhasil ditolak. Customer akan diminta mengunggah ulang bukti pembayaran.' });
  } catch (error) {
    console.error('Error rejectPayment:', error);
    res.status(500).json({ message: 'Terjadi kesalahan saat menolak pembayaran', error: error.message });
  }
};

module.exports = {
  createQuotation,
  getAllQuotations, 
  getById,           
  submitPenawaran,    
  reviewPenawaran,    
  updateStatusPesanan,
  submitChecklistPDI,
  createDeliveryOrder,
  receiveUnit,
  createGuestQuotation,
  trackQuotation,
  uploadDPProof,
  rejectPayment,
};