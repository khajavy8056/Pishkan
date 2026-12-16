import 'package:flutter/material.dart';

/// Only shown when server-side payment policy explicitly requires a choice.
/// The server validates the chosen provider again before creating any payment.
Future<String?> choosePaymentGateway(BuildContext context, List<dynamic> rawProviders) {
  final providers = rawProviders.whereType<Map>().map((item) => Map<String, dynamic>.from(item)).toList();
  if (providers.length == 1) return Future.value('${providers.first['code'] ?? ''}');
  if (providers.isEmpty) return Future.value(null);
  return showModalBottomSheet<String>(
    context: context,
    isScrollControlled: true,
    showDragHandle: true,
    builder: (sheetContext) => SafeArea(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(18, 4, 18, 24),
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          const Text('انتخاب درگاه پرداخت', style: TextStyle(fontSize: 17, fontWeight: FontWeight.w800)),
          const SizedBox(height: 7),
          Text('یکی از درگاه‌های فعال را انتخاب کنید.', style: TextStyle(color: Theme.of(sheetContext).hintColor, fontSize: 12)),
          const SizedBox(height: 12),
          for (final provider in providers)
            Card(
              margin: const EdgeInsets.only(bottom: 8),
              child: ListTile(
                leading: const CircleAvatar(child: Icon(Icons.account_balance_rounded)),
                title: Text('${provider['label'] ?? provider['code'] ?? 'درگاه'}', style: const TextStyle(fontWeight: FontWeight.w700)),
                subtitle: provider['sandbox'] == true ? const Text('محیط آزمایشی؛ پول واقعی جابه‌جا نمی‌شود') : null,
                trailing: const Icon(Icons.chevron_left_rounded),
                onTap: () => Navigator.of(sheetContext).pop('${provider['code'] ?? ''}'),
              ),
            ),
          TextButton(onPressed: () => Navigator.of(sheetContext).pop(), child: const Text('انصراف')),
        ]),
      ),
    ),
  );
}
