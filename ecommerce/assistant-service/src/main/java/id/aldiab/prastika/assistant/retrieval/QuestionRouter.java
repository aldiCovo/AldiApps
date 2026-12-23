package id.aldiab.prastika.assistant.retrieval;

import java.util.List;
import java.util.Locale;
import java.util.regex.Pattern;

/**
 * Sends questions about live data to the chat bot's tools instead of the index (SPEC FR-7): the
 * customer's own orders, payments and vouchers, and current stock. The index may be up to 15
 * minutes old and holds no customer data, so it must not answer these. General questions about
 * vouchers or payment ("jenis voucher apa saja?") stay with the FAQ.
 */
public final class QuestionRouter {

	public enum Route {
		KNOWLEDGE, TOOLS;

		public String label() {
			return name().toLowerCase(Locale.ROOT);
		}
	}

	/** "saya", "aku", "ku" and friends: the question is about the customer's own data. */
	private static final String MINE = "(?:\\s*(?:ku|saya|aku|gue|gw|sy))";

	private static final List<Pattern> LIVE = List.of(
			// Own orders, parcels and tracking numbers.
			Pattern.compile("\\b(?:pesanan|orderan|order|paket|belanjaan|resi)" + MINE + "\\b"),
			Pattern.compile("\\bstatus (?:pesanan|order|orderan|paket)\\b"),
			Pattern.compile("\\b(?:pesanan|order|invoice) (?:no(?:mor)?\\.?\\s*)?#?\\d{1,10}\\b"),
			// Own payments and refunds.
			// "Sudah bayar" is always about the customer's payment; "belum bayar" only with "saya", because
			// "cara membatalkan pesanan yang belum dibayar" is a general question for the FAQ.
			Pattern.compile("\\b(?:sudah|udah)\\s+(?:saya\\s+|aku\\s+)?(?:bayar|transfer|dibayar)\\b"),
			Pattern.compile("\\b(?:saya|aku|sy)\\s+belum\\s+(?:bayar|transfer)\\b"),
			Pattern.compile("\\b(?:pembayaran|uang|dana|refund|transferan)" + MINE + "\\b"),
			// Own vouchers.
			Pattern.compile("\\b(?:voucher|kupon|kode promo)" + MINE + "\\b"),
			Pattern.compile("\\b(?:punya|dapat|dapet)\\s+voucher\\b"),
			// Current stock, unless the customer asks how to check it.
			Pattern.compile("^(?!.*\\b(?:cara|bagaimana|gimana)\\b).*\\b(?:stok|stock|restock|ready)"),
			Pattern.compile("\\b(?:masih|msh)\\s+(?:ada|tersedia|ready)\\b"));

	private QuestionRouter() {
	}

	public static Route route(String question) {
		String text = question.toLowerCase(Locale.ROOT).replaceAll("\\s+", " ").strip();
		for (Pattern pattern : LIVE) {
			if (pattern.matcher(text).find()) {
				return Route.TOOLS;
			}
		}
		return Route.KNOWLEDGE;
	}
}
