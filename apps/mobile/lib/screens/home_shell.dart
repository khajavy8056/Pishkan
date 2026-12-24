import 'dart:async';

import 'package:flutter/material.dart';

import '../core/home_navigation.dart';
import '../core/payment_return.dart';
import '../core/motion.dart';
import '../core/tour.dart';
import '../core/theme.dart';
import '../models/models.dart';
import '../services/notifier.dart';
import '../services/push.dart';
import '../services/services.dart';
import '../widgets/notification_card.dart';
import '../widgets/wave_nav_bar.dart';
import '../widgets/widgets.dart';
import 'home.dart';
import 'login.dart';
import 'notification_route.dart';
import 'profile.dart';
import 'payments.dart';
import 'wallet.dart';
import 'requests.dart';
import 'request_detail.dart';
import 'services_catalog.dart';

/// Main customer shell (approved design): four bottom tabs — خانه، خدمات،
/// پیگیری‌ها، پروفایل. A gentle foreground poll turns server notifications
/// into floating in-app banners (the background twin raises tray
/// notifications), and notification taps deep-link into the right place.
class HomeShell extends StatefulWidget {
  const HomeShell({super.key, this.openProfileOnStart = false});

  final bool openProfileOnStart;

  @override
  State<HomeShell> createState() => _HomeShellState();
}

class _HomeShellState extends State<HomeShell> with WidgetsBindingObserver {
  int _index = 0;
  Timer? _pollTimer;
  Timer? _bannerTimer;
  final List<AppNotificationEvent> _bannerQueue = [];
  AppNotificationEvent? _visibleBanner;
  int _unread = 0;
  bool _mandatoryVerificationCheckRunning = false;
  bool _mandatoryVerificationDialogOpen = false;

  /// Tabs are addressed by the home shortcuts too (ثبت درخواست → خدمات…).
  void selectTab(int index) => setState(() => _index = index);

  Future<void> _askNotificationsPermission() async {
    try {
      await NotifierService.requestPermission();
    } catch (_) {}
  }

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    session.addListener(_sessionChanged);
    homeNavigationRequests.addListener(_returnHome);
    homeTabRequests.addListener(_onTabRequest);
    PaymentReturnStore.pending.addListener(_paymentReturnChanged);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      _paymentReturnChanged();
      unawaited(_checkMandatoryVerificationCodes());
    });
    NotifierService.onTapLink = _openLink;
    // Native push has its own tap channel: a notification tapped while the app
    // was closed never went through the polling service, so without this the
    // app would open on the home screen instead of the case it was about.
    PushService.onLink = _openLink;
    final pushedLink = PushService.takePendingLaunchLink();
    if (pushedLink != null && pushedLink.isNotEmpty) {
      WidgetsBinding.instance.addPostFrameCallback((_) => _openLink(pushedLink));
    }
    // Bind this phone to the signed-in account (safe to repeat: the server keys
    // the row by token and reassigns the owner).
    unawaited(PushService.registerWithServer());
    // Ask for the notification permission once the customer is inside the
    // app (never on the splash, where it could stall first paint).
    unawaited(_askNotificationsPermission());
    // Opened by tapping a tray notification while the app was closed?
    final pendingLaunchPayload = NotifierService.takePendingLaunchPayload();
    if (pendingLaunchPayload != null && pendingLaunchPayload.isNotEmpty) {
      WidgetsBinding.instance.addPostFrameCallback((_) => _openLink(pendingLaunchPayload));
    }
    // The tour catalogue is per person and small: fetched once here so a step
    // can point at anything on any screen, including this shell's own tabs.
    unawaited(TourController.instance.load());
    _refreshUnread();
    if (widget.openProfileOnStart) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) Navigator.of(context).push(MaterialPageRoute(builder: (_) => const EditProfileScreen()));
      });
    }
    // First check shortly after entering, then every 30s while visible.
    Future<void>.delayed(const Duration(seconds: 4), _poll);
    _pollTimer = Timer.periodic(const Duration(seconds: 30), (_) => _poll());
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    session.removeListener(_sessionChanged);
    homeNavigationRequests.removeListener(_returnHome);
    homeTabRequests.removeListener(_onTabRequest);
    PaymentReturnStore.pending.removeListener(_paymentReturnChanged);
    _pollTimer?.cancel();
    _bannerTimer?.cancel();
    if (NotifierService.onTapLink == _openLink) NotifierService.onTapLink = null;
    if (PushService.onLink == _openLink) PushService.onLink = null;
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      _poll();
      _refreshUnread();
      // Returning to the foreground is the cheapest moment to re-bind this
      // phone: a token fetched late (no Google reachable on first run) or a
      // row the server pruned while we were away heals here, without waiting
      // for the next cold start.
      unawaited(PushService.refreshToken());
      unawaited(_checkMandatoryVerificationCodes());
      return;
    }
  }

  /// A pending customer code is a blocking, case-specific task. Recheck on
  /// every cold start and every resume, and keep asking for the next one until
  /// each challenge is submitted or has expired on the server.
  Future<void> _checkMandatoryVerificationCodes() async {
    if (!mounted || !session.isSignedIn || _mandatoryVerificationCheckRunning || _mandatoryVerificationDialogOpen) return;
    _mandatoryVerificationCheckRunning = true;
    try {
      while (mounted && session.isSignedIn) {
        final pendingChallenges = await fetchPendingRequestVerificationCodes();
        if (!mounted || pendingChallenges.isEmpty) break;
        _mandatoryVerificationDialogOpen = true;
        final submitted = await showDialog<bool>(
          context: context,
          barrierDismissible: false,
          builder: (_) => MandatoryVerificationCodeDialog(challenge: pendingChallenges.first),
        );
        _mandatoryVerificationDialogOpen = false;
        if (submitted != true) break;
      }
    } catch (_) {
      // The app must remain usable when the server is temporarily unreachable;
      // the next resume retries before any new challenge can be overlooked.
    } finally {
      _mandatoryVerificationDialogOpen = false;
      _mandatoryVerificationCheckRunning = false;
    }
  }

  void _onTabRequest() {
    final index = homeTabRequests.value;
    if (index == null || !mounted) return;
    homeTabRequests.value = null;
    selectTab(index);
  }

  void _returnHome() {
    if (mounted && _index != 0) selectTab(0);
  }

  void _sessionChanged() {
    if (!session.isSignedIn) {
      // Tour state follows the person, not the phone: the next account to sign
      // in has its own answers about what it has already been shown.
      TourController.instance.resetForNewSession();
    }
    if (!session.isSignedIn && mounted) {
      Navigator.pushAndRemoveUntil(context, MaterialPageRoute(builder: (_) => const LoginScreen()), (_) => false);
    }
  }

  Future<void> _refreshUnread() async {
    try {
      final feed = await fetchNotifications(limit: 5);
      if (mounted) setState(() => _unread = (feed['unreadCount'] as num?)?.toInt() ?? 0);
    } catch (_) {}
  }

  Future<void> _poll() async {
    if (!mounted || !session.isSignedIn) return;
    _refreshUnread();
    final events = await NotifierService.checkForUpdates(systemNotifications: false);
    if (!mounted || events.isEmpty) return;
    setState(() => _bannerQueue.addAll(events));
    _showNextBanner();
  }

  void _showNextBanner() {
    if (_visibleBanner != null || _bannerQueue.isEmpty || !mounted) return;
    setState(() => _visibleBanner = _bannerQueue.removeAt(0));
    _bannerTimer?.cancel();
    _bannerTimer = Timer(const Duration(seconds: 6), _dismissBanner);
  }

  void _dismissBanner() {
    if (!mounted) return;
    setState(() => _visibleBanner = null);
    Future<void>.delayed(const Duration(milliseconds: 350), _showNextBanner);
  }

  void _paymentReturnChanged() {
    if (!mounted || PaymentReturnStore.pending.value == null) return;
    final Uri? returnUri = PaymentReturnStore.take();
    if (returnUri == null) return;
    final paymentId = returnUri.queryParameters['paymentId'] ?? '';
    final purpose = returnUri.queryParameters['purpose'] ?? '';
    final result = returnUri.queryParameters['result'] ?? '';
    final requestId = returnUri.queryParameters['requestId'] ?? '';
    if (purpose == 'invoice' && requestId.isNotEmpty) {
      // A paid invoice belongs to a case, so remove the abandoned form/browser
      // return route and land on that same case in the app. Its own load fetches
      // the server-confirmed payment state; the deep link is navigation only.
      Navigator.of(context).pushAndRemoveUntil(
        MaterialPageRoute(builder: (_) => RequestDetailScreen(requestId: requestId)),
        (route) => route.isFirst,
      );
      return;
    }
    final destination = purpose == 'wallet'
        ? WalletScreen(returnPaymentId: paymentId, returnResult: result)
        : PaymentsScreen(returnPaymentId: paymentId, returnResult: result);
    Navigator.of(context).push(MaterialPageRoute(builder: (_) => destination));
  }

  void _openLink(String link) {
    if (mounted) openCustomerNotification(context, link);
  }

  @override
  Widget build(BuildContext context) {
    // HeroMode is not optional here. IndexedStack keeps every tab alive, and
    // Flutter collects Hero widgets from the whole subtree -- so the same
    // service shown by both the home tab and the catalog would register one
    // tag twice and throw during a page transition. Disabling heroes on the
    // hidden tabs keeps exactly one live copy, the visible one.
    final pages = <Widget>[
      HeroMode(enabled: _index == 0, child: HomeTab(onOpenTab: selectTab, unreadCount: _unread, onNotificationsChanged: _refreshUnread)),
      HeroMode(enabled: _index == 1, child: const ServicesCatalogTab()),
      HeroMode(enabled: _index == 2, child: const RequestsTab()),
      HeroMode(enabled: _index == 3, child: const ProfileTab()),
    ];
    return PopScope(
      canPop: _index == 0,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop && _index != 0) selectTab(0);
      },
      child: Scaffold(
        body: PageWash(child: Stack(children: [
          // The tabs cross-fade rather than snapping. KeyedSubtree gives the
          // switcher a distinct child per tab, which is what makes it animate
          // at all -- an IndexedStack alone looks identical frame to frame.
          SoftSwitcher(
            duration: PishkanMotion.quick,
            child: KeyedSubtree(key: ValueKey(_index), child: IndexedStack(index: _index, children: pages)),
          ),
          _banner(),
        ])),
        // A floating white pill that sits above the content instead of a bar
        // welded to the bottom edge. The reference has it detached with the
        // page visible underneath, which is what makes the layout feel like one
        // surface rather than a stack of chrome.
        extendBody: true,
        bottomNavigationBar: _navPill(),
      ),
    );
  }

  Widget _navPill() {
    // The bar owns its own painting, shadows and hill; the shell only says
    // which destination is selected and what the four of them are.
    //
    // Order is left-to-right on screen. The app is RTL, so `Row` lays the
    // first child on the right — which is where «خانه» sits in the reference.
    return WaveNavBar(
      index: _index,
      onSelect: (i) {
        if (i != _index) Haptics.select();
        selectTab(i);
      },
      items: const [
        WaveNavItem(icon: Icons.home_outlined, activeIcon: Icons.home_rounded, label: 'خانه'),
        WaveNavItem(icon: Icons.grid_view_outlined, activeIcon: Icons.grid_view_rounded, label: 'خدمات'),
        WaveNavItem(icon: Icons.fact_check_outlined, activeIcon: Icons.fact_check_rounded, label: 'پیگیری‌ها'),
        WaveNavItem(icon: Icons.person_outline_rounded, activeIcon: Icons.person_rounded, label: 'پروفایل'),
      ],
    );
  }

  /// Floating fresh-notification card (ride-hailing style), with a stage
  /// progress bar when it is about a case.
  Widget _banner() {
    final event = _visibleBanner;
    return AnimatedPositioned(
      duration: const Duration(milliseconds: 320),
      curve: Curves.easeOutCubic,
      top: event == null ? -160 : MediaQuery.of(context).padding.top + 10,
      left: 14,
      right: 14,
      // Fade as well as slide. Without this the card is fully opaque while it
      // is still above the screen edge, so it appears to pop rather than
      // arrive, and the reversed animation looks like a glitch.
      child: AnimatedOpacity(
        opacity: event == null ? 0 : 1,
        duration: PishkanMotion.standard,
        curve: PishkanMotion.enter,
        child: event == null
          ? const SizedBox.shrink()
          : PishkanNotificationCard(
              event: event,
              compact: true,
              onTap: () {
                final link = event.link;
                _dismissBanner();
                _openLink(link);
              },
              onDismiss: _dismissBanner,
            ),
      ),
    );
  }
}

/// Non-dismissible launch gate for customer-entered third-party codes.
///
/// The notification itself never contains a secret; this dialog asks for the
/// code only after the customer is authenticated and before they can continue
/// using the app. The request detail page remains available from the notice too.
class MandatoryVerificationCodeDialog extends StatefulWidget {
  const MandatoryVerificationCodeDialog({super.key, required this.challenge});

  final Map<String, dynamic> challenge;

  @override
  State<MandatoryVerificationCodeDialog> createState() => _MandatoryVerificationCodeDialogState();
}

class _MandatoryVerificationCodeDialogState extends State<MandatoryVerificationCodeDialog> {
  final TextEditingController _code = TextEditingController();
  Timer? _expiryTimer;
  bool _consent = false;
  bool _busy = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    final expiresAt = DateTime.tryParse(asStr(widget.challenge['expiresAt']));
    if (expiresAt != null) {
      final remaining = expiresAt.difference(DateTime.now());
      _expiryTimer = Timer(remaining.isNegative ? Duration.zero : remaining, () {
        if (mounted) Navigator.of(context).pop(true);
      });
    }
  }

  @override
  void dispose() {
    _expiryTimer?.cancel();
    _code.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (_busy || !_consent || _code.text.trim().isEmpty) return;
    setState(() { _busy = true; _error = null; });
    final requestId = asStr(widget.challenge['requestId']);
    final challengeId = asStr(widget.challenge['id']);
    try {
      await submitRequestVerificationCode(requestId, challengeId, _code.text.trim());
      if (mounted) Navigator.of(context).pop(true);
    } catch (_) {
      // Expired or cancelled challenges are no longer returned by the server.
      // In that case the gate can close; otherwise leave it open and let the
      // customer retry without discarding what they typed.
      try {
        final pendingChallenges = await fetchPendingRequestVerificationCodes();
        final stillPending = pendingChallenges.any((item) => asStr(item['id']) == challengeId);
        if (mounted && !stillPending) {
          Navigator.of(context).pop(true);
          return;
        }
      } catch (_) {}
      if (mounted) setState(() => _error = 'ثبت کد انجام نشد. اتصال را بررسی کنید و دوباره تلاش کنید.');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final serviceTitle = asStr(widget.challenge['serviceTitle']);
    final stageTitle = asStr(widget.challenge['stageTitle']);
    final trackingCode = asStr(widget.challenge['trackingCode']);
    return PopScope(
      canPop: false,
      child: AlertDialog(
        icon: const Icon(Icons.lock_clock_rounded),
        title: const Text('برای ادامه، کد این پرونده را ثبت کنید'),
        content: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text('خدمت: $serviceTitle', style: const TextStyle(fontWeight: FontWeight.w700)),
              const SizedBox(height: 4),
              Text('پرونده: $trackingCode • مرحله: $stageTitle', style: const TextStyle(fontSize: 12)),
              const SizedBox(height: 12),
              const Text(
                'کد را از سامانهٔ مقصد دریافت کنید، سپس همین‌جا در اپ تک‌پیشخوان وارد کنید. این کد، کد ورود پیکشان یا کد پیگیری نیست؛ اگر سامانهٔ مقصد گفته کد را با دیگران به اشتراک نگذارید، آن را وارد نکنید.',
                style: TextStyle(fontSize: 12, height: 1.8),
              ),
              const SizedBox(height: 12),
              TextField(
                controller: _code,
                onChanged: (_) => setState(() {}),
                keyboardType: TextInputType.number,
                autofillHints: const [AutofillHints.oneTimeCode],
                maxLength: 12,
                textAlign: TextAlign.center,
                enabled: !_busy,
                decoration: const InputDecoration(labelText: 'کد یک‌بارمصرف سامانهٔ مقصد', hintText: '۴ تا ۱۲ رقم'),
              ),
              CheckboxListTile(
                value: _consent,
                onChanged: _busy ? null : (value) => setState(() => _consent = value ?? false),
                controlAffinity: ListTileControlAffinity.leading,
                contentPadding: EdgeInsets.zero,
                dense: true,
                title: const Text(
                  'تأیید می‌کنم کد برای همین پرونده صادر شده و ارائهٔ آن مجاز است.',
                  style: TextStyle(fontSize: 11, height: 1.7),
                ),
              ),
              if (_error != null)
                Padding(
                  padding: const EdgeInsets.only(top: 4),
                  child: Text(_error!, style: const TextStyle(color: PishkanColors.danger, fontSize: 12)),
                ),
            ],
          ),
        ),
        actions: [
          SizedBox(
            width: double.infinity,
            child: FilledButton(
              onPressed: _busy || !_consent || _code.text.trim().isEmpty ? null : _submit,
              child: _busy
                  ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2))
                  : const Text('ثبت امن کد و ادامه'),
            ),
          ),
        ],
      ),
    );
  }
}
