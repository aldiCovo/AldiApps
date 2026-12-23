package id.aldiab.prastika.assistant.retrieval;

import static org.assertj.core.api.Assertions.assertThat;

import id.aldiab.prastika.assistant.retrieval.QuestionRouter.Route;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

class QuestionRouterTest {

	@ParameterizedTest
	@ValueSource(strings = {
			"Pesanan saya sudah sampai mana?",
			"pesananku kok belum dikirim",
			"Status pesanan dong kak",
			"order no 1234 gimana?",
			"Resi saya berapa?",
			"Saya sudah bayar tapi masih menunggu",
			"aku belum transfer, masih bisa?",
			"refund saya kapan masuk?",
			"Voucher saya apa saja?",
			"aku punya voucher ga?",
			"Gamis Alya ukuran L stoknya ada?",
			"yang hitam ready kak?",
			"Masih ada yang navy?",
	})
	void sendsLiveDataQuestionsToTheTools(String question) {
		assertThat(QuestionRouter.route(question)).isEqualTo(Route.TOOLS);
	}

	@ParameterizedTest
	@ValueSource(strings = {
			"Bahan gamis Alya panas tidak?",
			"Jenis voucher apa saja yang ada?",
			"Bagaimana cara memakai voucher?",
			"Metode pembayaran apa saja?",
			"Bagaimana cara cek stok ukuran?",
			"Berapa lama pengiriman ke Medan?",
			"Kapan admin membalas chat?",
			"Bisa tukar ukuran?",
			"Ada gamis untuk lebaran?",
			"Gimana cara membatalkan pesanan yang belum dibayar?",
	})
	void keepsGeneralQuestionsForTheIndex(String question) {
		assertThat(QuestionRouter.route(question)).isEqualTo(Route.KNOWLEDGE);
	}
}
