import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';

import '../core/api.dart';
import '../core/payment_gateways.dart';
import '../core/format.dart';
import '../core/service_icons.dart';
import '../core/sizes.dart';
import '../core/tour.dart';
import '../core/theme.dart';
import '../models/models.dart';
import '../services/notifier.dart';
import '../services/services.dart';
import '../widgets/dynamic_form.dart';
import '../widgets/widgets.dart';
import 'request_detail.dart';

/// Submit-a-request wizard (approved design): اطّلاعات ← مدارک ← بررسی ←
/// تأیید. The form and documents are exactly the ones the office configured
/// for this service; the payable total always comes from the server quote
/// and the request only becomes active after the server confirms it.
class RequestFormScreen extends StatefulWidget {
  const RequestFormScreen({super.key, required this.service});

  final CatalogService service;

  @override
  State<RequestFormScreen> createState() => _RequestFormScreenState();
}

class _RequestFormScreenState extends State<RequestFormScreen> {
  static const _stepLabels = ['اطّلاعات', 'مدارک', 'بررسی', 'تأیید'];

  final _formKey = GlobalKey<DynamicFormState>();
  final Map<String, dynamic> _values = {};
  final Map<String, ({String fileId, String name, bool checked, String profileId})> _requirementFiles = {};
  final Map<String, String> _requirementErrors = {};
  final Set<String> _uploading = {};
  final _discountCode = TextEditingController();
  final String _idempotencyKey = 'app-${DateTime.now().microsecondsSinceEpoch.toRadixString(16)}';

  int _step = 0;
  String _priority = 'normal';
  String _paymentMethod = 'online';
  Map<String, dynamic>? _quote;
  bool _quoting = false;
  int _quoteGeneration = 0;
  String? _quoteError;
  bool _submitting = false;
  bool _paymentStarting = false;
  bool _loadingAutofill = false;
  List<Map<String, dynamic>> _profileDocs = [];

  /// Whether this upload should also go into the customer's document archive.
  ///
  /// It defaults on, and it is now a visible switch rather than something the
  /// app did quietly behind the customer's back. Archiving a passport scan into
  /// a profile is the kind of thing a person should be told about and allowed
  /// to refuse — and the payoff is real: the next request with the same
  /// requirement fills itself in instead of asking for the same photograph
  /// again.
  bool _saveToProfile = true;
  String _createdRequestId = '';
  String _createdTrackingCode = '';

  List<String> get _allowedMethods {
    final raw = widget.service.raw['paymentMethods'];
    final list = raw is List ? raw.map((e) => e.toString()).where((e) => e == 'online' || e == 'wallet').toList() : <String>[];
    return list.isEmpty ? const ['online', 'wallet'] : list;
  }

  @override
  void initState() {
    super.initState();
    _paymentMethod = _allowedMethods.first;
    _refreshQuote();
    _loadProfileDocs();
  }

  Future<void> _loadProfileDocs() async {
    try {
      final result = await fetchMyDocuments();
      if (mounted) setState(() => _profileDocs = asMapList(result['items']));
    } catch (_) { /* Upload remains available when the archive is offline. */ }
  }

  List<Map<String, dynamic>> _matchingDocs(DocumentRequirement requirement) => _profileDocs.where((doc) =>
    requirement.documentType.isNotEmpty && requirement.documentType != 'other' &&
    asStr(doc['docType']) == requirement.documentType && asStr(doc['status']) == 'approved' &&
    asStr(doc['validity']) != 'expired').toList();

  Future<void> _chooseProfileDoc(DocumentRequirement requirement) async {
    final docs = _matchingDocs(requirement);
    final selected = await showModalBottomSheet<Map<String, dynamic>>(
      context: context, builder: (ctx) => SafeArea(child: Column(mainAxisSize: MainAxisSize.min, children: [
        const Padding(padding: EdgeInsets.all(16), child: Text('انتخاب مدرک تأییدشده پروفایل', style: TextStyle(fontWeight: FontWeight.w800))),
        Flexible(child: ListView(shrinkWrap: true, children: [for (final doc in docs) ListTile(
          title: Text(asStr(doc['title'])), subtitle: Text('تأییدشده · ${faDate(doc['createdAt'])}'),
          onTap: () => Navigator.pop(ctx, doc),
        )])),
      ])),
    );
    if (selected == null || !mounted) return;
    final consent = await confirmDialog(context, 'استفاده از مدرک پروفایل؟',
      'مدرک انتخاب‌شده به این پرونده پیوست می‌شود. چون قبلاً تأیید شده، دوباره در انتظار تأیید قرار نمی‌گیرد.', confirmLabel: 'تأیید و استفاده');
    if (!consent || !mounted) return;
    setState(() {
      _requirementErrors.remove(requirement.key);
      _requirementFiles[requirement.key] = (fileId: '', name: asStr(selected['title']), checked: true, profileId: asStr(selected['id']));
    });
  }

  @override
  void dispose() {
    _discountCode.dispose();
    super.dispose();
  }

  Future<void> _refreshQuote() async {
    final generation = ++_quoteGeneration;
    setState(() {
      _quoting = true;
      _quote = null;
      _quoteError = null;
    });
    try {
      final quote = await fetchQuote(widget.service.id, priority: _priority, discountCode: _discountCode.text.trim());
      if (mounted && generation == _quoteGeneration) setState(() => _quote = quote);
    } on ApiException catch (error) {
      if (mounted && generation == _quoteGeneration) setState(() => _quoteError = error.message);
    } catch (_) {
      if (mounted && generation == _quoteGeneration) setState(() => _quoteError = 'استعلام مبلغ از سرور انجام نشد.');
    } finally {
      if (mounted && generation == _quoteGeneration) setState(() => _quoting = false);
    }
  }

  num get _displayTotal => _quote == null ? widget.service.computedTotal : asNum(_quote!['total']);

  Future<void> _pickRequirementFile(DocumentRequirement requirement) async {
    final file = await pickDocumentFile(context);
    if (file == null) return;
    setState(() { _uploading.add(requirement.key); _requirementFiles.remove(requirement.key); _requirementErrors.remove(requirement.key); });
    try {
      final screenPhoto = shouldScreenDocumentPhoto(requirement.title, type: requirement.documentType);
      final uploaded = await api.uploadFile(file, documentQuality: screenPhoto);
      final fileId = asStr(uploaded['id']);
      final name = file.path.split(Platform.pathSeparator).last;
      final isPhoto = asStr(uploaded['mime']).startsWith('image/');
      final checked = screenPhoto && isPhoto && uploaded['documentQuality'] == 'passed';
      if (screenPhoto && isPhoto && !checked) throw ApiException('سرور هنوز بررسی کیفیت تصویر را پشتیبانی نمی‌کند؛ از دفتر بخواهید سرور را به‌روزرسانی کند.');
      if (mounted) {
        setState(() => _requirementFiles[requirement.key] = (fileId: fileId, name: name, checked: checked, profileId: ''));
        if (_saveToProfile) {
          await saveMappedProfileDocument(context, fileId, requirement.title, requirement.documentType);
          await _loadProfileDocs();
        }
      }
    } on ApiException catch (error) {
      if (mounted) setState(() => _requirementErrors[requirement.key] = error.message);
    } catch (_) {
      if (mounted) setState(() => _requirementErrors[requirement.key] = 'بررسی یا بارگذاری انجام نشد. اتصال را بررسی و دوباره تلاش کنید.');
    } finally {
      if (mounted) setState(() => _uploading.remove(requirement.key));
    }
  }

  /// The small card that points at the autofill shortcut, shown the first time
  /// the customer touches the form.
  ///
  /// Three rules, all of them the user's: it is a hint and not a gate (nothing is
  /// blocked, typing continues underneath); if it is not pressed it simply goes
  /// away and does nothing; and it is asked about once per device, because a
  /// second showing is a nag. It is also only ever *considered* when there is
  /// actually something to fill — the fetch decides, so the promise is never made
  /// about an empty profile.
  bool _hintVisible = false;
  bool _hintConsidered = false;

  Future<void> _maybeShowAutofillHint() async {
    if (_hintConsidered || _hintVisible) return;
    _hintConsidered = true;
    if (await AppPrefs.autofillHintSeen()) return;
    int fillable;
    try {
      final values = asMap(asMap(await api.getData('/api/auth/profile/autofill'))['values']);
      fillable = widget.service.formFields.where((field) {
        final empty = !_values.containsKey(field.key) || asStr(_values[field.key]).trim().isEmpty;
        return empty && asStr(values[field.key]).trim().isNotEmpty;
      }).length;
    } catch (_) {
      return; // A hint must never cost a customer anything, not even a spinner.
    }
    if (fillable == 0 || !mounted) return;
    await AppPrefs.setAutofillHintSeen();
    if (mounted) setState(() => _hintVisible = true);
  }

  Widget _autofillHint() {
    return SoftCard(
      child: Row(children: [
        const Icon(Icons.auto_awesome, size: 18, color: PishkanColors.primary),
        const SizedBox(width: 8),
        Expanded(
          child: Text('اطلاعات این فرم را از پروفایل خودتان پر کنید.',
              style: TextStyle(fontSize: 12, color: context.ink, height: 1.8)),
        ),
        TextButton(onPressed: () { setState(() => _hintVisible = false); _fillFromProfile(); },
            child: const Text('پر کردن', style: TextStyle(fontWeight: FontWeight.w800))),
        TextButton(onPressed: () => setState(() => _hintVisible = false), child: const Text('بعداً')),
      ]),
    );
  }

  Future<void> _fillFromProfile() async {
    setState(() => _loadingAutofill = true);
    try {
      final data = asMap(await api.getData('/api/auth/profile/autofill'));
      if (!mounted) return;
      final count = _formKey.currentState?.fillEmptyFromProfile(asMap(data['values'])) ?? 0;
      showSnack(context, count > 0 ? '$count مورد از اطلاعات پروفایل در فیلدهای خالی قرار گرفت.' : 'فیلد خالی منطبق با اطلاعات پروفایل پیدا نشد.');
    } on ApiException catch (error) {
      if (mounted) showSnack(context, error.message, error: true);
    } finally {
      if (mounted) setState(() => _loadingAutofill = false);
    }
  }

  void _next() {
    if (_step == 0) {
      final formError = _formKey.currentState?.validate();
      if (formError != null) {
        showSnack(context, formError, error: true);
        return;
      }
    }
    if (_step == 1) {
      if (_uploading.isNotEmpty) { showSnack(context, 'تا پایان بررسی مدارک صبر کنید.', error: true); return; }
      for (final requirement in widget.service.requirements) {
        if (requirement.required && !_requirementFiles.containsKey(requirement.key)) {
          showSnack(context, 'مدرک «${requirement.title}» الزامی است.', error: true);
          // The snack says what is missing once and vanishes. If the same wall
          // is met twice, the customer is not reading snackbars — they are
          // looking for the control — so the tour asks the server for a short
          // pointer at the picker they have not noticed, and nothing more.
          unawaited(TourController.instance.fireHint('confirm-before-document'));
          return;
        }
      }
    }
    setState(() => _step = (_step + 1).clamp(0, 3));
  }

  Future<void> _submit() async {
    if (_quoting || _quote == null) {
      showSnack(context, 'ابتدا مبلغ را از سرور استعلام کنید.', error: true);
      return;
    }
    final formError = _formKey.currentState?.validate();
    if (formError != null) {
      setState(() => _step = 0);
      showSnack(context, formError, error: true);
      return;
    }
    setState(() => _submitting = true);
    try {
      final created = await createRequest(
        serviceId: widget.service.id,
        formData: _values,
        paymentMethod: _paymentMethod,
        priority: _priority,
        discountCode: _discountCode.text.trim(),
        documentIds: [
          for (final entry in _requirementFiles.entries)
            {
              if (entry.value.profileId.isNotEmpty) ...{'customerDocumentId': entry.value.profileId, 'confirmReuse': true} else 'fileId': entry.value.fileId,
              'requirementKey': entry.key,
              'title': widget.service.requirements.firstWhere((r) => r.key == entry.key, orElse: () => DocumentRequirement.fromJson({'key': entry.key, 'title': entry.value.name})).title,
            },
        ],
        idempotencyKey: _idempotencyKey,
      );
      if (!mounted) return;
      playAppSound('success');
      // The profile kept what it did not know. Naming it is what turns an
      // invisible side effect into a promise the customer can see: the next
      // service will already have these.
      final learned = created['profileLearned'];
      if (learned is List && learned.isNotEmpty) {
        showSnack(context, '${faDigits(learned.length.toString())} مورد (${learned.map((item) => item.toString()).join('، ')}) در پروفایل شما هم ذخیره شد.');
      }
      final requestId = asStr(created['id']);
      setState(() {
        _createdRequestId = requestId;
        _createdTrackingCode = asStr(created['trackingCode']);
      });
      // For a paid online service, take the customer straight from final submit
      // to the gateway. The success/request screen remains the recovery path if
      // the gateway is unavailable or the customer cancels provider selection.
      if (_paymentMethod == 'online' && _displayTotal > 0 && requestId.isNotEmpty) {
        await _payCreatedOnline();
      }
      if (!mounted) return;
      setState(() => _step = 3);
    } on ApiException catch (error) {
      if (mounted) showSnack(context, error.message, error: true);
    } catch (_) {
      if (mounted) showSnack(context, 'ثبت درخواست انجام نشد. دوباره تلاش کنید.', error: true);
    } finally {
      if (mounted) setState(() => _submitting = false);
    }
  }

  Future<bool> _payCreatedOnline() async {
    if (_paymentStarting || _createdRequestId.isEmpty) return false;
    setState(() => _paymentStarting = true);
    try {
      final detail = await fetchRequestDetail(_createdRequestId);
      final unpaid = detail.unpaidInvoices;
      if (unpaid.isEmpty) {
        if (mounted) showSnack(context, 'فاکتور پرداخت‌نشده‌ای برای این پرونده نیست.');
        return false;
      }
      final invoiceId = asStr(unpaid.first['id']);
      var started = await payInvoiceOnline(invoiceId);
      if (asBool(started['selectionRequired'])) {
        final provider = await choosePaymentGateway(context, started['providers'] as List? ?? const []);
        if (provider == null || !mounted) return false;
        started = await payInvoiceOnline(invoiceId, provider: provider);
      }
      final paymentUrl = asStr(started['paymentUrl']);
      final uri = paymentUrl.isEmpty ? null : Uri.tryParse(api.absolute(paymentUrl));
      if (uri == null || !uri.hasScheme || !{'http', 'https'}.contains(uri.scheme)) {
        throw ApiException('نشانی امن درگاه پرداخت دریافت نشد.');
      }
      final launched = await launchUrl(uri, mode: LaunchMode.externalApplication);
      if (!launched && mounted) showSnack(context, 'باز کردن درگاه پرداخت ممکن نشد. درخواست ثبت شده است؛ از صفحهٔ پرونده دوباره تلاش کنید.', error: true);
      return launched;
    } on ApiException catch (error) {
      if (mounted) showSnack(context, '${error.message} درخواست ثبت شده است؛ می‌توانید بعداً از صفحهٔ پرونده دوباره پرداخت کنید.', error: true);
      return false;
    } catch (_) {
      if (mounted) showSnack(context, 'درگاه باز نشد. درخواست ثبت شده است؛ از صفحهٔ پرونده دوباره تلاش کنید.', error: true);
      return false;
    } finally {
      if (mounted) setState(() => _paymentStarting = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: Text(widget.service.title, overflow: TextOverflow.ellipsis)),
      // The action bar below carries the keyboard inset itself, so the scaffold
      // must not also resize for it — that would move the bar twice and leave a
      // gap of blank surface under it.
      resizeToAvoidBottomInset: false,
      body: Column(children: [
        // `autostart: true` on the first element of a screen is what asks the
        // tour whether it should begin — the question is asked when the thing it
        // explains appears, not on a timer that may fire before it exists.
        TourAnchor(name: 'request-form', autostart: true, child: _stepper()),
        Expanded(
          child: ListView(padding: const EdgeInsets.fromLTRB(16, 6, 16, 18), children: [
            switch (_step) {
              0 => _infoStep(),
              1 => _documentsStep(),
              2 => _reviewStep(),
              _ => _doneStep(),
            },
          ]),
        ),
      ]),
      // The bar belongs in the Scaffold's own slot (not as the last child of the
      // Column above, which never moved when the keyboard opened) and it brings
      // the keyboard inset with it, so "ثبت نهایی" stays reachable on the step
      // where it is the only way forward.
      bottomNavigationBar: _actionBar(),
    );
  }

  Widget _stepper() {
    return Padding(
      padding: const EdgeInsets.fromLTRB(22, 14, 22, 6),
      child: Row(children: [
        for (var i = 0; i < 4; i++) ...[
          Column(mainAxisSize: MainAxisSize.min, children: [
            AnimatedContainer(
              duration: const Duration(milliseconds: 200),
              width: 34,
              height: 34,
              alignment: Alignment.center,
              decoration: BoxDecoration(
                shape: BoxShape.circle,
                color: i < _step ? PishkanColors.success : i == _step ? PishkanColors.primary : context.surfaceHigh,
                border: Border.all(color: i <= _step ? Colors.transparent : const Color(0xFFCBD5E1), width: 1.6),
                boxShadow: i == _step ? [BoxShadow(color: PishkanColors.primary.withOpacity(0.35), blurRadius: 9, offset: const Offset(0, 3))] : null,
              ),
              child: i < _step
                  ? Icon(Icons.check_rounded, color: Colors.white, size: 18)
                  : Text(faDigits('${i + 1}'), style: TextStyle(fontWeight: FontWeight.w800, fontSize: 13, color: i == _step ? Colors.white : context.inkMuted)),
            ),
            const SizedBox(height: 4),
            Text(_stepLabels[i], style: TextStyle(fontSize: 10.5, fontWeight: i == _step ? FontWeight.w800 : FontWeight.w500, color: i == _step ? PishkanColors.primary : context.inkMuted)),
          ]),
          if (i < 3)
            Expanded(
              child: Container(
                height: 2.5,
                margin: const EdgeInsets.only(bottom: 18, left: 6, right: 6),
                decoration: BoxDecoration(color: i < _step ? PishkanColors.success : const Color(0xFFE2E8F0), borderRadius: BorderRadius.circular(99)),
              ),
            ),
        ],
      ]),
    );
  }

  Widget _serviceChip() {
    final service = widget.service;
    return SoftCard(
      child: Row(children: [
        IconMedallion(artwork: artworkForService(service), size: 48),
        const SizedBox(width: 12),
        Expanded(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(service.title, style: TextStyle(fontWeight: FontWeight.w800, fontSize: 14, color: context.ink)),
            if (service.durationText.isNotEmpty) Text(faDigits(service.durationText), style: TextStyle(fontSize: 11, color: context.inkMuted)),
          ]),
        ),
        Text(faPayable(_displayTotal), style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 13, color: PishkanColors.primary)),
      ]),
    );
  }

  Widget _infoStep() {
    final service = widget.service;
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      _serviceChip(),
      if (widget.service.preRegistration) ...[
        const SizedBox(height: 10),
        SoftCard(child: Text('پیش‌ثبت‌نام: با تکمیل فرم و پرداخت، پرونده تا زمان شروع خدمت در صف اجرا قرار نمی‌گیرد و در شروع به روند عادی می‌رود.', style: TextStyle(fontSize: 12, height: 1.8, color: context.ink))),
      ],
      const SectionTitle(title: 'اطّلاعات درخواست'),
      if (service.formFields.isNotEmpty) Align(alignment: Alignment.centerRight, child: TextButton.icon(onPressed: _loadingAutofill ? null : _fillFromProfile, icon: Icon(Icons.person_outline_rounded), label: Text(_loadingAutofill ? 'در حال دریافت…' : 'استفاده از اطلاعات پروفایل خودم'))),
      if (service.formFields.isEmpty)
        SoftCard(child: Text('این خدمت فرم اطلاعاتی ندارد؛ مستقیم به مرحلهٔ مدارک بروید.', style: TextStyle(color: context.inkMuted, fontSize: 13, height: 1.9)))
      else ...[
        if (_hintVisible) _autofillHint(),
        // A tap anywhere in the form is what "touching the first field" means
        // here; translucent so the tap still reaches the input underneath.
        GestureDetector(
          behavior: HitTestBehavior.translucent,
          onTapDown: (_) => _maybeShowAutofillHint(),
          child: SoftCard(child: DynamicForm(key: _formKey, fields: service.formFields, values: _values)),
        ),
      ],
    ]);
  }

  Widget _documentsStep() {
    final service = widget.service;
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      const SectionTitle(title: 'بارگذاری مدارک'),
      _saveToProfileSwitch(),
      const SizedBox(height: 10),
      if (service.requirements.isEmpty)
        SoftCard(child: Text('این خدمت مدرک از پیش‌تعریف‌شده‌ای ندارد. اگر بعداً مدرکی لازم شد، کارشناس در پرونده اطلاع می‌دهد و از همین اپ ارسالش می‌کنید.', style: TextStyle(color: context.inkMuted, fontSize: 13, height: 1.9)))
      else
        SoftCard(
          // The block a tour step frames: naming it here is what lets the
          // guide point at the customer's own documents instead of describing
          // them from memory.
          child: TourAnchor(name: 'request-documents', child: Column(children: [
            for (var i = 0; i < service.requirements.length; i++) ...[
              _requirementRow(service.requirements[i]),
              if (i < service.requirements.length - 1) const Divider(height: 22),
            ],
          ])),
        ),
      const SizedBox(height: 10),
      Text('عکس واضح و خوانا از اصل مدرک بفرستید؛ کیفیت پایین، بررسی را عقب می‌اندازد.', textAlign: TextAlign.center, style: TextStyle(fontSize: 11.5, color: context.inkMuted)),
    ]);
  }

  /// The archive opt-in.
  ///
  /// Stated as a benefit rather than as a warning, because that is what it is:
  /// a school certificate uploaded once is never asked for again, and the
  /// customer's own profile already shows these files. Turning it off does not
  /// weaken the current request — the document still reaches the case — it only
  /// means the next one will ask again.
  Widget _saveToProfileSwitch() {
    final sizes = context.sizes;
    final dark = context.isDark;
    return Padding(
      padding: EdgeInsets.only(bottom: sizes.s(2)),
      child: InkWell(
        borderRadius: BorderRadius.circular(14),
        onTap: () => setState(() => _saveToProfile = !_saveToProfile),
        child: Container(
          padding: EdgeInsets.symmetric(horizontal: sizes.s(12), vertical: sizes.s(10)),
          decoration: BoxDecoration(
            color: _saveToProfile
                ? PishkanColors.primary.withOpacity(dark ? 0.16 : 0.07)
                : (dark ? const Color(0xFF17233A) : const Color(0xFFF4F7FC)),
            borderRadius: BorderRadius.circular(14),
            border: Border.all(
              color: _saveToProfile
                  ? PishkanColors.primary.withOpacity(0.45)
                  : (dark ? const Color(0xFF27395A) : const Color(0xFFE3EAF6)),
            ),
          ),
          child: Row(children: [
            Icon(
              _saveToProfile ? Icons.bookmark_added_rounded : Icons.bookmark_border_rounded,
              size: sizes.s(19),
              color: _saveToProfile ? PishkanColors.primary : context.inkMuted,
            ),
            SizedBox(width: sizes.s(9)),
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(
                  'ذخیره در پروفایل من',
                  style: TextStyle(
                    fontSize: sizes.s(12.5),
                    fontWeight: FontWeight.w800,
                    color: _saveToProfile ? PishkanColors.primary : context.ink,
                  ),
                ),
                SizedBox(height: sizes.s(2)),
                Text(
                  'برای درخواست‌های بعدی دوباره بارگذاری نکنید؛ همین مدرک از پروفایل انتخاب می‌شود.',
                  style: TextStyle(fontSize: sizes.s(10.5), height: 1.6, color: context.inkMuted),
                ),
              ]),
            ),
            SizedBox(width: sizes.s(8)),
            Switch.adaptive(
              value: _saveToProfile,
              onChanged: (v) => setState(() => _saveToProfile = v),
              activeColor: PishkanColors.primary,
            ),
          ]),
        ),
      ),
    );
  }

  Widget _requirementRow(DocumentRequirement requirement) {
    final uploaded = _requirementFiles[requirement.key];
    final busy = _uploading.contains(requirement.key);
    final error = _requirementErrors[requirement.key];
    final color = error != null ? PishkanColors.danger : uploaded?.checked == true ? PishkanColors.success : PishkanColors.primary;
    return Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Container(
        padding: const EdgeInsets.all(9),
        decoration: BoxDecoration(color: color.withOpacity(0.12), shape: BoxShape.circle),
        child: Icon(error != null ? Icons.error_outline : uploaded?.checked == true ? Icons.check_circle_rounded : uploaded != null ? Icons.hourglass_top_rounded : Icons.cloud_upload_outlined, color: color, size: 21),
      ),
      const SizedBox(width: 10),
      Expanded(
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text('${requirement.title}${requirement.required ? ' *' : ''}', style: TextStyle(fontWeight: FontWeight.w700, fontSize: 13)),
          if (requirement.description.isNotEmpty) Text(requirement.description, style: TextStyle(fontSize: 11.5, color: context.inkMuted, height: 1.8)),
          if (uploaded != null) Text(uploaded.profileId.isNotEmpty ? '${uploaded.name} — تأییدشده در پروفایل' : uploaded.checked ? '${uploaded.name} — بررسی اولیه تصویر گذشت؛ در انتظار بررسی کارشناس' : '${uploaded.name} — خوانایی خودکار بررسی نشد؛ در انتظار کارشناس', style: TextStyle(fontSize: 11, color: color)),
          if (error != null) Text(error, style: const TextStyle(fontSize: 11.5, color: PishkanColors.danger, height: 1.7)),
          if (_matchingDocs(requirement).isNotEmpty)
            TourAnchor(
              name: 'profile-document-picker',
              child: TextButton.icon(onPressed: busy ? null : () => _chooseProfileDoc(requirement), icon: const Icon(Icons.folder_shared_outlined, size: 18), label: const Text('انتخاب مدرک تأییدشده پروفایل')),
            ),
        ]),
      ),
      busy
          ? const SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2))
          : TextButton(
              onPressed: () {
                // The reported mistake exactly: a document the profile already
                // holds is photographed again instead of picked from it. The
                // first time is nobody's fault; the third time is a pattern, and
                // the server is what decides which one this is.
                if (_matchingDocs(requirement).isNotEmpty) {
                  unawaited(TourController.instance.fireHint('document-from-profile'));
                }
                unawaited(_pickRequirementFile(requirement));
              },
              child: Text(uploaded == null ? 'بارگذاری' : 'جایگزین'),
            ),
    ]);
  }

  String _readableValue(FormFieldDef field) {
    final value = _values[field.key];
    if (value == null || value == '') return '—';
    if (value is bool) return value ? 'بله' : 'خیر';
    if (value is List) return value.join('، ');
    return faDigits(value.toString());
  }

  Widget _reviewStep() {
    final service = widget.service;
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      _serviceChip(),
      const SectionTitle(title: 'بررسی اطلاعات'),
      SoftCard(
        child: Column(children: [
          if (service.formFields.isEmpty)
            Align(alignment: Alignment.centerRight, child: Text('اطلاعات فرمی برای این خدمت ثبت نشده است.', style: TextStyle(color: context.inkMuted, fontSize: 12.5)))
          else
            for (var i = 0; i < service.formFields.length; i++) ...[
              Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(service.formFields[i].label, style: TextStyle(fontSize: 12, color: context.inkMuted)),
                const SizedBox(width: 12),
                Expanded(child: Text(_readableValue(service.formFields[i]), textAlign: TextAlign.end, style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w700, color: context.ink))),
              ]),
              if (i < service.formFields.length - 1) const Divider(height: 18),
            ],
          if (_requirementFiles.isNotEmpty) ...[
            const Divider(height: 22),
            for (final entry in _requirementFiles.entries)
              Row(children: [
                const Icon(Icons.attach_file_rounded, size: 16, color: PishkanColors.success),
                const SizedBox(width: 6),
                Expanded(child: Text(entry.value.name, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 12))),
              ]),
          ],
        ]),
      ),
      const SectionTitle(title: 'پرداخت و سرعت انجام'),
      SoftCard(
        child: TourAnchor(name: 'request-price', child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          if (service.urgentAvailable) ...[
            const Text('سرعت انجام', style: TextStyle(fontWeight: FontWeight.w700, fontSize: 13)),
            const SizedBox(height: 8),
            SegmentedButton<String>(
              segments: [
                ButtonSegment(
                  value: 'normal',
                  label: Column(mainAxisSize: MainAxisSize.min, children: [
                    const Text('عادی'),
                    if (widget.service.durationText.isNotEmpty)
                      Text(faDigits(widget.service.durationText), style: const TextStyle(fontSize: 10)),
                  ]),
                ),
                ButtonSegment(
                  value: 'high',
                  label: Column(mainAxisSize: MainAxisSize.min, children: [
                    const Text('فوری ⚡'),
                    if (widget.service.urgentDurationText.isNotEmpty)
                      Text(faDigits(widget.service.urgentDurationText), style: const TextStyle(fontSize: 10)),
                    if (widget.service.urgentPercent > 0)
                      Text('٪${faDigits(widget.service.urgentPercent)} افزایش', style: const TextStyle(fontSize: 9)),
                  ]),
                ),
              ],
              selected: {_priority},
              onSelectionChanged: (next) {
                setState(() => _priority = next.first);
                _refreshQuote();
              },
            ),
            const SizedBox(height: 14),
          ],
          TextField(
            controller: _discountCode,
            onChanged: (_) {
              _quoteGeneration++;
              setState(() { _quote = null; _quoting = false; _quoteError = null; });
            },
            decoration: InputDecoration(
              labelText: 'کد تخفیف (اختیاری)',
              prefixIcon: const Icon(Icons.local_offer_outlined),
              suffixIcon: TextButton(onPressed: _quoting ? null : _refreshQuote, child: const Text('اعمال')),
            ),
          ),
          const SizedBox(height: 14),
          const Text('روش پرداخت', style: TextStyle(fontWeight: FontWeight.w700, fontSize: 13)),
          const SizedBox(height: 8),
          Wrap(spacing: 8, children: [
            if (_allowedMethods.contains('online'))
              ChoiceChip(
                label: const Text('پرداخت آنلاین (درگاه)'),
                selected: _paymentMethod == 'online',
                onSelected: (_) => setState(() => _paymentMethod = 'online'),
              ),
            if (_allowedMethods.contains('wallet'))
              ChoiceChip(
                label: const Text('کیف پول'),
                selected: _paymentMethod == 'wallet',
                onSelected: (_) => setState(() => _paymentMethod = 'wallet'),
              ),
          ]),
          if (_quoteError != null) ...[
            const SizedBox(height: 8),
            Text(_quoteError!, style: const TextStyle(color: PishkanColors.danger, fontSize: 12)),
          ],
          if (_quote == null && !_quoting)
            TextButton(onPressed: _refreshQuote, child: const Text('استعلام مبلغ از سرور')),
          const Divider(height: 26),
          Row(children: [
            Text(_quote == null ? 'مبلغ تخمینی' : 'مبلغ قابل پرداخت', style: TextStyle(fontWeight: FontWeight.w800)),
            const Spacer(),
            if (_quoting) const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2)),
            const SizedBox(width: 6),
            Text(faPayable(_displayTotal), style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 17, color: PishkanColors.primary)),
          ]),
        ])),
      ),
    ]);
  }

  Widget _doneStep() {
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      const SizedBox(height: 18),
      Center(
        child: Container(
          padding: const EdgeInsets.all(24),
          decoration: BoxDecoration(color: PishkanColors.success.withOpacity(0.12), shape: BoxShape.circle),
          child: Icon(Icons.check_rounded, size: 56, color: PishkanColors.success),
        ),
      ),
      const SizedBox(height: 16),
      Center(child: Text('درخواست شما با موفقیت ثبت شد 🎉', style: TextStyle(fontWeight: FontWeight.w800, fontSize: 16.5, color: context.ink))),
      const SizedBox(height: 8),
      if (_createdTrackingCode.isNotEmpty)
        Center(child: Text('کد پیگیری: ${faDigits(_createdTrackingCode)}', style: TextStyle(fontSize: 13, color: context.inkMuted))),
      const SizedBox(height: 10),
      Text(
        'پروندهٔ شما ساخته شد. از این لحظه، هر مرحله‌ای که پرونده جلو برود با اعلان همین اپ خبردار می‌شوید و در بخش «پیگیری‌ها» می‌توانید سیر آن را ببینید.',
        textAlign: TextAlign.center,
        style: TextStyle(fontSize: 12.5, color: context.inkMuted, height: 2),
      ),
      const SizedBox(height: 20),
      if (_paymentMethod == 'online' && _createdRequestId.isNotEmpty && _displayTotal > 0) ...[
        PlushButton(
          label: 'پرداخت آنلاین هزینهٔ خدمت', icon: Icons.payment_rounded, loading: _paymentStarting,
          onPressed: _paymentStarting ? null : () => unawaited(_payCreatedOnline()),
        ),
        const SizedBox(height: 10),
        Text('رسیدگی کارشناس بعد از پرداخت شروع می‌شود؛ اگر همین حالا پرداخت نکنید، بعداً از داخل پرونده هم می‌توانید پرداخت کنید.', textAlign: TextAlign.center, style: TextStyle(fontSize: 11.5, color: context.inkMuted, height: 1.9)),
        const SizedBox(height: 12),
      ],
      if (_createdRequestId.isNotEmpty)
        OutlinedButton.icon(
          onPressed: () => Navigator.pushReplacement(context, MaterialPageRoute(builder: (_) => RequestDetailScreen(requestId: _createdRequestId))),
          icon: const Icon(Icons.fact_check_outlined),
          label: const Text('مشاهدهٔ پرونده'),
        ),
    ]);
  }

  Widget _actionBar() {
    final sizes = context.sizes;
    final barPadding = EdgeInsets.fromLTRB(sizes.gutter, sizes.s(10), sizes.gutter, sizes.s(12));
    final barDecoration = BoxDecoration(
      borderRadius: BorderRadius.vertical(top: Radius.circular(sizes.s(24))),
      boxShadow: [BoxShadow(color: const Color(0x140B1F3A), blurRadius: sizes.s(18), offset: Offset(0, -sizes.s(5)))],
    );
    // `KeyboardAwareBar`, not a plain Container: the last step of this flow has
    // fields, and the «ثبت نهایی درخواست» button used to end up under the
    // keyboard, so the customer had to close it just to find the way forward.
    if (_step == 3) {
      return KeyboardAwareBar(
        padding: barPadding,
        decoration: barDecoration,
        child: PlushButton(label: 'بازگشت به خانه', icon: Icons.home_rounded, onPressed: () => Navigator.of(context).popUntil((route) => route.isFirst)),
      );
    }
    return KeyboardAwareBar(
      padding: barPadding,
      decoration: barDecoration,
      child: Row(children: [
        if (_step > 0) ...[
          Expanded(
            flex: 3,
            child: OutlinedButton(onPressed: _submitting ? null : () => setState(() => _step = _step - 1), child: const Text('مرحلهٔ قبل')),
          ),
          const SizedBox(width: 10),
        ],
        Expanded(
          flex: 5,
          // The one control every flow ends on, named so a guide can point at
          // it — and so a tour step never has to describe a button it cannot
          // see measured.
          child: TourAnchor(
            name: 'request-submit',
            child: PlushButton(
            label: _step == 2 ? (widget.service.preRegistration ? 'ثبت پیش‌ثبت‌نام' : 'ثبت نهایی درخواست') : 'مرحلهٔ بعد',
            arrow: _step < 2,
            icon: _step == 2 ? Icons.check_circle_rounded : null,
            loading: _submitting,
            onPressed: _step == 2 ? _submit : _next,
          ),
          ),
        ),
      ]),
    );
  }
}
