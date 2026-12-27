import 'dart:async';

import 'package:flutter/material.dart';

import '../core/api.dart';
import '../core/biometric.dart';
import '../core/format.dart';
import '../core/motion.dart';
import '../core/theme.dart';
import '../models/models.dart';
import '../platform/web_bridge.dart';
import '../services/notifier.dart' show AppPrefs, NotifierService;
import '../services/experts.dart';
import '../services/push.dart';
import '../services/services.dart';
import '../widgets/otp_code_formatter.dart';
import '../widgets/widgets.dart';
import 'home_shell.dart';
import 'install_guide.dart';

enum _Step { phone, code, approval }

/// A single phone-first customer entrance. The API determines whether a number
/// belongs to an existing customer or needs registration; both paths use OTP.
class LoginScreen extends StatefulWidget {
  const LoginScreen({super.key, this.lockMessage = ''});

  /// Shown when arriving here because the biometric lock was not passed.
  final String lockMessage;

  @override
  State<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends State<LoginScreen> {
  AppConfig? _config;
  bool _configLoading = true;
  String _configError = '';
  bool _busy = false;
  bool _verified = false;
  bool _verificationInFlight = false;
  bool _canBiometric = false;
  int _codeLength = 6;
  int _resendIn = 0;
  int _expiresIn = 0;
  String _flow = 'login';
  String _deliveredChannel = 'sms';
  String _debugCode = '';
  _Step _step = _Step.phone;
  Timer? _resendTimer;
  Timer? _expiryTimer;

  final _mobile = TextEditingController();
  final _code = TextEditingController();

  @override
  void initState() {
    super.initState();
    unawaited(_loadConfig());
    _code.addListener(_onCodeChanged);
    session.addListener(_refreshBiometric);
    _refreshBiometric();
    // First run of a fresh install lands here before any account exists, so
    // this is the earliest honest moment to ask for the notification
    // permission — the office requirement is that the dialog appears on
    // install/first open, not only after sign-in. Android shows the system
    // dialog once per install; HomeShell asks again for upgrades that keep
    // the session.
    // Reaching this screen while a session already exists means navigation sent
    // a signed-in customer backwards — the common one is the back button from
    // the profile form, which registration pushes on top of the replaced login
    // route. Asking for a code already entered reads as "it threw me out", so go
    // forward to the app instead.
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted || !session.isSignedIn) return;
      _goHome();
    });
    // On an iPhone opened from a tab, the permission dialog does not exist yet:
    // iOS only grants web push to an app on the home screen. Asking there is a
    // silent no-op, so the honest first-run answer is the install guide — and it
    // is also the only place where the four Safari steps can be shown while the
    // customer is still deciding.
    WidgetsBinding.instance.addPostFrameCallback((_) async {
      final runtime = await readRuntimeState();
      if (!mounted) return;
      if (runtime.isIos && !runtime.standalone) {
        await showInstallGuide(context, runtime);
        return;
      }
      unawaited(NotifierService.requestPermission());
    });
  }

  Future<void> _loadConfig() async {
    if (mounted) setState(() { _configLoading = true; _configError = ''; });
    final config = await fetchAppConfig();
    if (!mounted) return;
    setState(() {
      _config = config;
      _configLoading = false;
      _configError = config == null ? 'تنظیمات ورود از سرور دریافت نشد.' : '';
    });
  }

  Future<void> _refreshBiometric() async {
    final available = session.isSignedIn && await AppPrefs.biometricEnabled() && await BiometricAuth.isAvailable();
    if (mounted) setState(() => _canBiometric = available && session.isSignedIn);
  }

  @override
  void dispose() {
    session.removeListener(_refreshBiometric);
    _code.removeListener(_onCodeChanged);
    _resendTimer?.cancel();
    _expiryTimer?.cancel();
    _mobile.dispose();
    _code.dispose();
    super.dispose();
  }

  void _goHome({bool openProfile = false}) {
    unawaited(PushService.refreshToken());
    unawaited(ExpertsOnlineService.syncSession());
    Navigator.pushReplacement(context, MaterialPageRoute(builder: (_) => HomeShell(openProfileOnStart: openProfile)));
  }

  Future<void> _run(Future<void> Function() action) async {
    setState(() => _busy = true);
    try {
      await action();
      Haptics.settle();
    } on ApiException catch (error) {
      Haptics.settle();
      if (mounted) showSnack(context, error.message, error: true);
    } catch (_) {
      Haptics.settle();
      if (mounted) showSnack(context, 'خطایی رخ داد. دوباره تلاش کنید.', error: true);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _biometricUnlock() async {
    final ok = await BiometricAuth.authenticate();
    if (!ok || !mounted) return;
    await _run(() async {
      try {
        await fetchMe().timeout(const Duration(seconds: 6));
      } on ApiException catch (error) {
        if (error.statusCode == 401 || error.statusCode != null) rethrow;
      } on TimeoutException {
        // A successful local biometric unlock can open cached sections; actions
        // continue to require server confirmation.
      }
      unawaited(registerDevice());
      if (mounted && session.isSignedIn) _goHome();
    });
  }

  void _startResendCountdown(int seconds) {
    _resendTimer?.cancel();
    setState(() => _resendIn = seconds);
    if (seconds <= 0) return;
    _resendTimer = Timer.periodic(const Duration(seconds: 1), (timer) {
      if (!mounted) { timer.cancel(); return; }
      setState(() {
        _resendIn = (_resendIn - 1).clamp(0, 9999).toInt();
        if (_resendIn == 0) timer.cancel();
      });
    });
  }

  void _startExpiryCountdown(int seconds) {
    _expiryTimer?.cancel();
    setState(() => _expiresIn = seconds);
    if (seconds <= 0) return;
    _expiryTimer = Timer.periodic(const Duration(seconds: 1), (timer) {
      if (!mounted) { timer.cancel(); return; }
      setState(() {
        _expiresIn = (_expiresIn - 1).clamp(0, 9999).toInt();
        if (_expiresIn == 0) timer.cancel();
      });
    });
  }

  Future<void> _sendOtp({String channel = 'sms'}) async {
    final mobile = enDigits(_mobile.text).trim();
    if (!validIranMobile(mobile)) {
      showSnack(context, 'شماره موبایل معتبر وارد کنید (مثل 09123456789).', error: true);
      return;
    }
    await _run(() async {
      final result = await requestOtp(mobile, purpose: 'customer', channel: channel);
      if (!mounted) return;
      setState(() {
        _step = _Step.code;
        _codeLength = result.codeLength;
        _flow = result.flow;
        _deliveredChannel = result.channel;
        _code.clear();
        _debugCode = result.debugCode;
        _verified = false;
      });
      _startResendCountdown(result.resendIn);
      _startExpiryCountdown(result.expiresIn);
      showSnack(context, result.channel == 'voice' ? 'کد تأیید از طریق تماس صوتی اعلام شد.' : 'کد تأیید پیامکی ارسال شد.');
    });
  }

  void _onCodeChanged() {
    if (!mounted || _step != _Step.code || _busy || _verificationInFlight || _expiresIn <= 0) return;
    if (_codeLength == 6 && isCompleteOtpCode(_code.text, length: _codeLength)) unawaited(_submitOtp());
  }

  Future<void> _submitOtp() async {
    if (_busy || _verificationInFlight) return;
    final mobile = enDigits(_mobile.text).trim();
    final code = normalizeOtpCode(_code.text).trim();
    if (!validIranMobile(mobile) || code.length != 6) {
      showSnack(context, 'شماره موبایل و کد شش‌رقمی را کامل وارد کنید.', error: true);
      return;
    }
    if (_expiresIn <= 0) {
      showSnack(context, 'مهلت کد پایان یافته است؛ کد تازه درخواست کنید.', error: true);
      return;
    }
    _verificationInFlight = true;
    try {
      await _run(() async {
        final outcome = await verifyCustomerOtp(mobile, code);
        if (!mounted) return;
        if (outcome['requiresApproval'] == true) {
          setState(() { _verified = true; _step = _Step.approval; });
          showSnack(context, 'شماره تأیید شد؛ حساب برای بررسی به دفتر ارسال شد.');
          return;
        }
        final isNewCustomer = outcome['flow'] == 'register';
        setState(() => _verified = true);
        Haptics.settle();
        await Future<void>.delayed(const Duration(milliseconds: 350));
        if (mounted) _goHome(openProfile: isNewCustomer);
      });
    } finally {
      _verificationInFlight = false;
    }
  }

  void _changeNumber() {
    setState(() {
      _step = _Step.phone;
      _verified = false;
      _code.clear();
      _debugCode = '';
    });
  }

  String _time(int seconds) {
    final minutes = (seconds ~/ 60).toString().padLeft(2, '0');
    final remainder = (seconds % 60).toString().padLeft(2, '0');
    return faDigits('$minutes:$remainder');
  }

  @override
  Widget build(BuildContext context) {
    final config = _config;
    final brand = config?.brandName ?? 'تک پیشخوان';
    final tagline = (config?.tagline.isNotEmpty == true) ? config!.tagline : 'سامانهٔ جامع خدمات دولت';
    return Scaffold(
      backgroundColor: context.isDark ? const Color(0xFF080E1D) : const Color(0xFFEEF3FF),
      body: SafeArea(
        child: Stack(children: [
          Positioned.fill(
            child: DecoratedBox(
              decoration: BoxDecoration(
                gradient: LinearGradient(
                  begin: Alignment.topRight,
                  end: Alignment.bottomLeft,
                  colors: context.isDark
                      ? const [Color(0xFF0D1731), Color(0xFF080E1D), Color(0xFF111331)]
                      : const [Color(0xFFE8F1FF), Color(0xFFF8FAFF), Color(0xFFEFEAFF)],
                ),
              ),
            ),
          ),
          Positioned(top: -90, right: -45, child: _glow(220, context.brand.withOpacity(context.isDark ? .13 : .15))),
          Positioned(bottom: 90, left: -60, child: _glow(230, const Color(0xFF8C68F5).withOpacity(context.isDark ? .11 : .14))),
          ListView(padding: const EdgeInsets.fromLTRB(22, 14, 22, 28), children: [
            if (_step == _Step.code)
              _otpHeader(brand, tagline)
            else
              _brandHeader(brand, tagline),

            if (widget.lockMessage.isNotEmpty) ...[
              const SizedBox(height: 12),
              _notice(widget.lockMessage, caution: true),
            ],
            const SizedBox(height: 18),
            if (_configLoading)
              _panel(child: const Center(child: Padding(padding: EdgeInsets.all(24), child: CircularProgressIndicator())))
            else if (config == null)
              _panel(child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                Text(_configError, textAlign: TextAlign.center, style: TextStyle(color: context.inkMuted, height: 1.7)),
                const SizedBox(height: 12),
                OutlinedButton.icon(onPressed: _configLoading ? null : _loadConfig, icon: const Icon(Icons.refresh_rounded), label: const Text('تلاش دوباره')),
              ]))
            else if (!config.otpLogin)
              _panel(child: _notice('ورود مشتریان فقط با شماره موبایل و کد یک‌بارمصرف انجام می‌شود. این روش در حال حاضر توسط دفتر فعال نشده است.', caution: true))
            else if (_step == _Step.approval)
              _approvalCard()
            else if (_step == _Step.code)
              _codeCard()
            else
              _phoneCard(),
            if (_canBiometric && _step == _Step.phone && config?.otpLogin == true) ...[
              const SizedBox(height: 12),
              OutlinedButton.icon(onPressed: _busy ? null : _biometricUnlock, icon: const Icon(Icons.fingerprint_rounded, size: 25), label: const Text('باز کردن حساب با اثر انگشت')),
            ],
            if (_step != _Step.code) ...[
              const SizedBox(height: 14),
              Row(mainAxisAlignment: MainAxisAlignment.center, children: [
                Icon(Icons.verified_user_outlined, size: 15, color: context.isDark ? const Color(0xFF91B8FF) : const Color(0xFF3567C8)),
                const SizedBox(width: 6),
                Text('ورود امن و ثبت‌نام فقط با شماره موبایل', style: TextStyle(fontSize: 10.5, color: context.inkMuted)),
              ]),
            ],
          ]),
        ]),
      ),
    );
  }

  Widget _brandHeader(String brand, String tagline) => Column(children: [
    Center(
      child: Container(
        padding: const EdgeInsets.all(9),
        decoration: BoxDecoration(color: context.surface, shape: BoxShape.circle, boxShadow: [BoxShadow(color: const Color(0xFF1452D9).withOpacity(.13), blurRadius: 22, offset: const Offset(0, 8))]),
        child: ClipOval(child: Image.asset('assets/icon.png', width: 58, height: 58)),
      ),
    ),
    const SizedBox(height: 10),
    Center(child: Text(brand, style: TextStyle(fontSize: 22, fontWeight: FontWeight.w900, color: context.ink))),
    const SizedBox(height: 4),
    Center(child: Text(tagline, style: TextStyle(color: context.inkMuted, fontSize: 12.5))),
  ]);

  Widget _otpHeader(String brand, String tagline) => Padding(
    padding: const EdgeInsets.only(bottom: 16),
    child: Row(
      textDirection: TextDirection.ltr,
      children: [
        Directionality(
          textDirection: TextDirection.rtl,
          child: TextButton.icon(
            onPressed: _busy ? null : _changeNumber,
            icon: const Icon(Icons.arrow_back_rounded, size: 17),
            label: const Text('بازگشت'),
            style: TextButton.styleFrom(foregroundColor: context.inkMuted, padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 9)),
          ),
        ),
        const SizedBox(width: 8),
        Expanded(
          child: Directionality(
            textDirection: TextDirection.rtl,
            child: Row(children: [
              Container(
                padding: const EdgeInsets.all(5),
                decoration: BoxDecoration(color: context.surface, shape: BoxShape.circle, boxShadow: [BoxShadow(color: context.brand.withOpacity(.15), blurRadius: 14)]),
                child: ClipOval(child: Image.asset('assets/icon.png', width: 38, height: 38)),
              ),
              const SizedBox(width: 8),
              Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(brand, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 14, fontWeight: FontWeight.w900, color: context.ink)),
                Text(tagline, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 9, color: context.inkMuted)),
              ])),
            ]),
          ),
        ),
      ],
    ),
  );

  Widget _phoneCard() => _panel(child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
    _cardIcon(Icons.smartphone_rounded),
    const SizedBox(height: 14),
    Text('ورود یا ثبت‌نام', textAlign: TextAlign.center, style: TextStyle(fontWeight: FontWeight.w900, fontSize: 19, color: context.ink)),
    const SizedBox(height: 6),
    Text('شماره موبایل را وارد کنید. سامانه تشخیص می‌دهد وارد حساب شوید یا ثبت‌نام را ادامه دهید.', textAlign: TextAlign.center, style: TextStyle(fontSize: 12, height: 1.8, color: context.inkMuted)),
    const SizedBox(height: 18),
    TextField(
      controller: _mobile,
      keyboardType: TextInputType.phone,
      autofillHints: const [AutofillHints.telephoneNumber],
      textInputAction: TextInputAction.done,
      onSubmitted: (_) => _sendOtp(),
      decoration: const InputDecoration(hintText: '09123456789', labelText: 'شماره موبایل', prefixIcon: Icon(Icons.phone_iphone_rounded)),
    ),
    const SizedBox(height: 16),
    PlushButton(label: 'دریافت کد تأیید', arrow: true, loading: _busy, onPressed: () => _sendOtp()),
  ]));

  Widget _otpHero() => SizedBox(
    height: 122,
    child: Stack(alignment: Alignment.center, children: [
      Transform.rotate(
        angle: -.12,
        child: Container(
          width: 158,
          height: 72,
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(80),
            border: Border.all(color: context.brand.withOpacity(context.isDark ? .32 : .22), width: 2),
            boxShadow: [BoxShadow(color: context.brand.withOpacity(.08), blurRadius: 18)],
          ),
        ),
      ),
      Container(
        width: 88,
        height: 88,
        decoration: BoxDecoration(shape: BoxShape.circle, color: context.brand.withOpacity(context.isDark ? .13 : .09)),
      ),
      Transform.rotate(
        angle: -.12,
        child: Container(
          width: 57,
          height: 96,
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(18),
            gradient: LinearGradient(begin: Alignment.topLeft, end: Alignment.bottomRight, colors: context.isDark ? const [Color(0xFF233C83), Color(0xFF111C3D)] : const [Color(0xFF528CF4), Color(0xFF243E9C)]),
            border: Border.all(color: context.isDark ? const Color(0xFF8DB6FF) : Colors.white, width: 3),
            boxShadow: [BoxShadow(color: context.brand.withOpacity(.25), blurRadius: 18, offset: const Offset(0, 9))],
          ),
          child: Stack(alignment: Alignment.center, children: [
            Positioned(top: 6, child: Container(width: 13, height: 3, decoration: BoxDecoration(color: Colors.white.withOpacity(.55), borderRadius: BorderRadius.circular(4)))),
            Icon(Icons.smartphone_rounded, size: 35, color: Colors.white.withOpacity(.3)),
            Icon(Icons.verified_user_rounded, size: 30, color: Colors.white.withOpacity(.96)),
          ]),
        ),
      ),
      Positioned(
        left: 26,
        bottom: 9,
        child: Container(
          width: 34,
          height: 34,
          decoration: BoxDecoration(color: context.positive, borderRadius: BorderRadius.circular(12), border: Border.all(color: context.surface, width: 2), boxShadow: [BoxShadow(color: context.positive.withOpacity(.28), blurRadius: 12)]),
          child: const Icon(Icons.check_rounded, color: Colors.white, size: 21),
        ),
      ),
      Positioned(right: 30, top: 13, child: Icon(Icons.auto_awesome_rounded, size: 18, color: context.isDark ? const Color(0xFF9AAEFF) : const Color(0xFF6D6CF7))),
    ]),
  );

  Widget _codeCard() => _panel(child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
    _otpHero(),
    const SizedBox(height: 4),
    Text('تأیید شماره موبایل', textAlign: TextAlign.center, style: TextStyle(fontWeight: FontWeight.w900, fontSize: 18, color: context.ink)),
    const SizedBox(height: 5),
    Text('کد تأیید برای شماره ${faMobileSpaced(_mobile.text)} ارسال شد؛ لطفاً کد شش‌رقمی را وارد کنید.', textAlign: TextAlign.center, style: TextStyle(fontSize: 12, height: 1.7, color: context.inkMuted)),
    const SizedBox(height: 4),
    Text(
      _deliveredChannel == 'voice' ? 'کد از طریق تماس صوتی اعلام شد.' : 'کد از طریق پیامک ارسال شد.',
      textAlign: TextAlign.center,
      style: TextStyle(fontSize: 11, color: context.inkMuted),
    ),
    const SizedBox(height: 2),
    Text(
      _flow == 'register' ? 'پس از تأیید، ساخت حساب جدید ادامه می‌یابد.' : 'پس از تأیید وارد حساب خود می‌شوید.',
      textAlign: TextAlign.center,
      style: TextStyle(fontSize: 10.5, color: context.inkMuted),
    ),
    const SizedBox(height: 18),
    _otpField(),
    const SizedBox(height: 9),
    Row(mainAxisAlignment: MainAxisAlignment.center, children: [
      Icon(Icons.schedule_rounded, size: 14, color: context.brand),
      const SizedBox(width: 5),
      Text('زمان باقی‌مانده: ${_time(_expiresIn)}', style: TextStyle(fontSize: 11, fontWeight: FontWeight.w700, color: context.brand)),
    ]),
    if (_debugCode.isNotEmpty) ...[const SizedBox(height: 12), _debugCodeNotice(_debugCode)],
    if (_verified) ...[
      const SizedBox(height: 12),
      _notice('شماره موبایل با موفقیت تأیید شد.', success: true),
    ],
    const SizedBox(height: 16),
    PlushButton(label: _verified ? 'شماره تأیید شد' : 'تأیید و ادامه', arrow: !_verified, loading: _busy, onPressed: _submitOtp),
    const SizedBox(height: 10),
    Row(children: [
      Expanded(child: PlushButton(
        compact: true,
        label: _resendIn > 0 ? 'تماس · ${faDigits(_resendIn)}ث' : 'تماس صوتی',
        icon: Icons.call_rounded,
        color: const Color(0xFF2584ED),
        onPressed: _busy || _resendIn > 0 ? null : () => _sendOtp(channel: 'voice'),
      )),
      const SizedBox(width: 8),
      Expanded(child: PlushButton(
        compact: true,
        label: _resendIn > 0
            ? 'پیامک · ${faDigits(_resendIn)}ث'
            : (_deliveredChannel == 'voice' ? 'پیامک مجدد' : 'ارسال مجدد'),
        icon: Icons.send_rounded,
        loading: _busy,
        onPressed: _resendIn > 0 ? null : () => _sendOtp(channel: 'sms'),
      )),
    ]),
    const SizedBox(height: 8),
    Row(mainAxisAlignment: MainAxisAlignment.center, children: [
      Icon(Icons.headset_mic_outlined, size: 14, color: context.inkMuted),
      const SizedBox(width: 5),
      Expanded(child: Text('اگر کد را دریافت نکردید، با پشتیبانی تماس بگیرید.', textAlign: TextAlign.center, style: TextStyle(fontSize: 10.5, color: context.inkMuted))),
    ]),
  ]));

  Widget _approvalCard() => _panel(child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
    _cardIcon(Icons.check_circle_rounded, success: true),
    const SizedBox(height: 12),
    Text('شماره تأیید شد', textAlign: TextAlign.center, style: TextStyle(fontWeight: FontWeight.w900, fontSize: 18, color: context.ink)),
    const SizedBox(height: 8),
    Text('حساب شما برای بررسی به دفتر ارسال شد. پس از فعال‌شدن حساب، با همین شماره موبایل وارد شوید.', textAlign: TextAlign.center, style: TextStyle(fontSize: 12, height: 1.9, color: context.inkMuted)),
    const SizedBox(height: 14),
    PlushButton(label: 'بازگشت', arrow: true, onPressed: _changeNumber),
  ]));

  Widget _otpField() {
    return Directionality(
      textDirection: TextDirection.ltr,
      child: AutofillGroup(
        child: AnimatedBuilder(
          animation: _code,
          builder: (context, _) {
            final value = normalizeOtpCode(_code.text);
            final colors = Theme.of(context).colorScheme;
            return Stack(alignment: Alignment.center, children: [
              IgnorePointer(
                child: Row(children: List.generate(_codeLength, (index) {
                  final filled = index < value.length;
                  final current = index == value.length && value.length < _codeLength;
                  final verified = _verified;
                  final borderColor = verified
                      ? context.positive
                      : (filled || current ? colors.primary : Theme.of(context).dividerColor);
                  final fillColor = verified
                      ? context.positive.withOpacity(context.isDark ? .18 : .10)
                      : (filled ? colors.primaryContainer : context.surface);
                  return Expanded(
                    child: AnimatedContainer(
                      duration: const Duration(milliseconds: 180),
                      height: 56,
                      margin: const EdgeInsets.symmetric(horizontal: 3),
                      alignment: Alignment.center,
                      decoration: BoxDecoration(
                        borderRadius: BorderRadius.circular(14),
                        color: fillColor,
                        border: Border.all(color: borderColor, width: current || verified ? 1.8 : 1),
                        boxShadow: current ? [BoxShadow(color: colors.primary.withOpacity(.12), blurRadius: 12, offset: const Offset(0, 4))] : null,
                      ),
                      child: Text(filled ? value[index] : (current ? '|' : ''), style: TextStyle(fontWeight: FontWeight.w900, fontSize: 20, color: verified ? context.positive : context.ink)),
                    ),
                  );
                })),
              ),
              Positioned.fill(
                child: Opacity(
                  opacity: 0.01,
                  child: TextField(
                    controller: _code,
                    autofocus: true,
                    keyboardType: TextInputType.number,
                    textInputAction: TextInputAction.done,
                    textAlign: TextAlign.center,
                    autofillHints: const [AutofillHints.oneTimeCode],
                    autocorrect: false,
                    enableSuggestions: false,
                    enableInteractiveSelection: true,
                    onSubmitted: (_) { if (_code.text.length == 6) _submitOtp(); },
                    inputFormatters: [OtpCodeTextInputFormatter(length: _codeLength)],
                    decoration: const InputDecoration(labelText: 'کد تأیید', border: InputBorder.none, isCollapsed: true, contentPadding: EdgeInsets.zero),
                  ),
                ),
              ),
            ]);
          },
        ),
      ),
    );
  }

  Widget _panel({required Widget child}) => Container(
    padding: const EdgeInsets.all(18),
    decoration: BoxDecoration(
      color: context.surface.withOpacity(context.isDark ? .92 : .91),
      borderRadius: BorderRadius.circular(25),
      border: Border.all(color: context.brand.withOpacity(context.isDark ? .22 : .13)),
      boxShadow: [BoxShadow(color: context.shadow.withOpacity(context.isDark ? .45 : .75), blurRadius: 24, offset: const Offset(0, 10))],
    ),
    child: child,
  );

  Widget _cardIcon(IconData icon, {bool success = false}) => Center(
    child: Container(
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: success ? context.positive.withOpacity(context.isDark ? .18 : .12) : context.brand.withOpacity(context.isDark ? .18 : .10),
        borderRadius: BorderRadius.circular(17),
      ),
      child: Icon(icon, color: success ? context.positive : context.brand, size: 26),
    ),
  );

  Widget _notice(String text, {bool caution = false, bool success = false}) {
    final color = success ? context.positive : caution ? context.caution : context.brand;
    return Container(
      padding: const EdgeInsets.all(13),
      decoration: BoxDecoration(color: color.withOpacity(context.isDark ? .16 : .10), borderRadius: BorderRadius.circular(15)),
      child: Text(text, textAlign: TextAlign.center, style: TextStyle(color: color, height: 1.7, fontSize: 12, fontWeight: success ? FontWeight.w700 : FontWeight.normal)),
    );
  }

  Widget _debugCodeNotice(String code) => Container(
    padding: const EdgeInsets.all(12),
    decoration: BoxDecoration(color: context.caution.withOpacity(context.isDark ? .14 : .10), borderRadius: BorderRadius.circular(14)),
    child: Text('کد آزمایشی محیط توسعه: ${faDigits(code)}', textDirection: TextDirection.rtl, textAlign: TextAlign.center, style: TextStyle(color: context.caution, fontSize: 11.5, fontWeight: FontWeight.w700)),
  );

  Widget _glow(double size, Color color) => Container(width: size, height: size, decoration: BoxDecoration(shape: BoxShape.circle, color: color));
}
