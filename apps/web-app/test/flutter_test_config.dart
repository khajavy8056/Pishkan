import 'dart:async';

import 'package:pishkan_app/platform/net_image.dart';

/// Runs once before every test file.
///
/// The app fetches pictures with an authenticated request instead of an `<img>`
/// tag. Under `flutter test` there is no server, and a request that is started
/// but never answers leaves a pending timer — which fails whichever test happens
/// to be running, with a message about timers instead of its own subject. Turning
/// fetching off here keeps every test measuring what it claims to measure.
Future<void> testExecutable(FutureOr<void> Function() testMain) async {
  netImageFetching = false;
  await testMain();
}
