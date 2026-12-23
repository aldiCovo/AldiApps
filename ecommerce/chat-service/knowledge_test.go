package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
	"unicode/utf8"
)

// CR-001: search_shop_knowledge, through assistant-service's /v1/retrieve.

func fakeAssistant(t *testing.T, handle func(w http.ResponseWriter, r *http.Request, body map[string]any)) *httptest.Server {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		raw, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(raw, &body)
		handle(w, r, body)
	}))
	t.Cleanup(server.Close)
	return server
}

func knowledgeShop(url string) *Shop {
	return newShop("http://search", "http://catalog", "http://order", "http://user").withKnowledge(url, "assistant-token")
}

func toolNames(tools []tool) []string {
	names := make([]string, len(tools))
	for i, t := range tools {
		names[i] = t.name
	}
	return names
}

func TestKnowledgeToolOnlyWithURLAndToken(t *testing.T) {
	for _, c := range []struct{ url, token string }{{"", ""}, {"http://a", ""}, {"", "token"}} {
		shop := newShop("s", "c", "o", "u").withKnowledge(c.url, c.token)
		if shop.knows() || len(shop.tools()) != len(botTools) {
			t.Fatalf("%+v: tool offered: %v", c, toolNames(shop.tools()))
		}
		if out, failed := shop.run(context.Background(), nil, "", "search_shop_knowledge", json.RawMessage(`{"query":"x"}`), &turn{}); !failed || out != "alat tidak dikenal" {
			t.Fatalf("%+v: ran without config: %q", c, out)
		}
	}
	shop := newShop("s", "c", "o", "u").withKnowledge("http://assistant/", "token")
	names := toolNames(shop.tools())
	if !shop.knows() || len(names) != len(botTools)+1 || names[len(names)-1] != "search_shop_knowledge" {
		t.Fatalf("tools: %v", names)
	}
	if shop.knowledgeURL != "http://assistant/v1/retrieve" {
		t.Fatalf("url: %s", shop.knowledgeURL)
	}
	// The shared list is never changed by adding the tool.
	if len(botTools) != len(newShop("s", "c", "o", "u").tools()) || toolNames(botTools)[len(botTools)-1] == "search_shop_knowledge" {
		t.Fatal("botTools changed")
	}
}

func TestKnowledgeRequestCarriesOnlyTheQuery(t *testing.T) {
	var got *http.Request
	var body map[string]any
	server := fakeAssistant(t, func(w http.ResponseWriter, r *http.Request, b map[string]any) {
		got, body = r, b
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"route":"knowledge","chunks":[{"source":"faq","id":"bayar-batas","title":"Berapa lama batas bayar?","text":"Pesanan menunggu pembayaran 24 jam.","score":0.91}]}`)
	})
	long := strings.Repeat("ukuran gamis ", 40)
	out, failed := knowledgeShop(server.URL).run(context.Background(), nil, "customer-bearer", "search_shop_knowledge",
		json.RawMessage(`{"query":"  `+long+`  "}`), &turn{})
	if failed {
		t.Fatalf("failed: %s", out)
	}
	if got.Method != http.MethodPost || got.URL.Path != "/v1/retrieve" || got.Header.Get("Authorization") != "Bearer assistant-token" {
		t.Fatalf("request: %s %s %q", got.Method, got.URL.Path, got.Header.Get("Authorization"))
	}
	question, _ := body["question"].(string)
	if n := utf8.RuneCountInString(question); n != maxKnowledgeQuery+1 || !strings.HasPrefix(question, "ukuran gamis") || !strings.HasSuffix(question, "…") {
		t.Fatalf("question cut to %d: %q", n, question)
	}
	if body["top_k"] != float64(knowledgeTopK) || len(body) != 2 {
		t.Fatalf("body: %v", body)
	}
	if strings.Contains(got.Header.Get("Authorization"), "customer-bearer") {
		t.Fatal("customer token sent")
	}
	var chunks []knowledgeChunk
	if err := json.Unmarshal([]byte(out), &chunks); err != nil || len(chunks) != 1 || chunks[0].ID != "bayar-batas" || chunks[0].Score != 0.91 {
		t.Fatalf("result: %s", out)
	}
}

func TestKnowledgeResultIsCut(t *testing.T) {
	server := fakeAssistant(t, func(w http.ResponseWriter, r *http.Request, _ map[string]any) {
		var chunks []string
		for i := 0; i < 7; i++ {
			chunks = append(chunks, `{"source":"product","id":"10`+string(rune('0'+i))+`","title":"t","text":"`+strings.Repeat("a", 900)+`","score":0.7}`)
		}
		_, _ = io.WriteString(w, `{"route":"knowledge","chunks":[`+strings.Join(chunks, ",")+`]}`)
	})
	out, failed := knowledgeShop(server.URL).searchKnowledge(context.Background(), "gamis")
	var chunks []knowledgeChunk
	if failed || json.Unmarshal([]byte(out), &chunks) != nil || len(chunks) != knowledgeTopK {
		t.Fatalf("result: %.200s", out)
	}
	if n := utf8.RuneCountInString(chunks[0].Text); n != maxKnowledgeText+1 {
		t.Fatalf("text not cut: %d", n)
	}
}

func TestKnowledgeAnswersWithoutPassages(t *testing.T) {
	cases := []struct {
		reply, want string
	}{
		{`{"route":"knowledge","chunks":[]}`, "tidak ada info di FAQ toko"},
		{`{"route":"tools","chunks":[]}`, "pakai alat data langsung"},
	}
	for _, c := range cases {
		server := fakeAssistant(t, func(w http.ResponseWriter, r *http.Request, _ map[string]any) {
			_, _ = io.WriteString(w, c.reply)
		})
		out, failed := knowledgeShop(server.URL).searchKnowledge(context.Background(), "q")
		if failed || !strings.HasPrefix(out, c.want) {
			t.Fatalf("%s: %q failed=%v", c.reply, out, failed)
		}
	}
}

func TestKnowledgeFailuresAreToolFailures(t *testing.T) {
	statuses := []int{http.StatusUnauthorized, http.StatusServiceUnavailable, http.StatusInternalServerError}
	for _, status := range statuses {
		server := fakeAssistant(t, func(w http.ResponseWriter, r *http.Request, _ map[string]any) {
			w.WriteHeader(status)
		})
		if out, failed := knowledgeShop(server.URL).searchKnowledge(context.Background(), "q"); !failed || out != "gagal: layanan toko tidak menjawab" {
			t.Fatalf("%d: %q", status, out)
		}
	}
	garbage := fakeAssistant(t, func(w http.ResponseWriter, r *http.Request, _ map[string]any) {
		_, _ = io.WriteString(w, "<html>")
	})
	if _, failed := knowledgeShop(garbage.URL).searchKnowledge(context.Background(), "q"); !failed {
		t.Fatal("bad JSON not a failure")
	}
	down := knowledgeShop("http://127.0.0.1:1")
	if _, failed := down.searchKnowledge(context.Background(), "q"); !failed {
		t.Fatal("unreachable not a failure")
	}
}

func TestKnowledgeTimeout(t *testing.T) {
	release := make(chan struct{})
	server := fakeAssistant(t, func(w http.ResponseWriter, r *http.Request, _ map[string]any) {
		select {
		case <-release:
		case <-r.Context().Done():
		}
	})
	defer close(release)
	shop := knowledgeShop(server.URL)
	shop.knowledge.Timeout = 100 * time.Millisecond
	start := time.Now()
	if _, failed := shop.searchKnowledge(context.Background(), "q"); !failed {
		t.Fatal("slow answer not a failure")
	}
	if took := time.Since(start); took > 2*time.Second {
		t.Fatalf("waited %s", took)
	}
	if knowledgeTimeout != 3*time.Second {
		t.Fatalf("timeout %s, CR-001 says 3 s", knowledgeTimeout)
	}
}

func TestPromptMentionsKnowledgeOnlyWhenOffered(t *testing.T) {
	now := time.Date(2026, 12, 23, 10, 0, 0, 0, jakarta)
	without, _ := systemPrompt(BotSettings{}, now, "", false)
	with, _ := systemPrompt(BotSettings{}, now, "", true)
	if strings.Contains(without, "search_shop_knowledge") {
		t.Fatal("rule without the tool")
	}
	if !strings.Contains(with, "cek dulu dengan search_shop_knowledge") || !strings.Contains(with, "\n- Setiap kali menyebut produk") {
		t.Fatalf("rule missing or misplaced:\n%s", with)
	}
	if strings.Replace(with, knowledgeRule(true), "", 1) != without {
		t.Fatal("the rule changes more than its own line")
	}
}

// The Gemini brain declares exactly the tools it is given and hands their results back.
func TestGeminiSeesKnowledgeTool(t *testing.T) {
	var asked []string
	gemini := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		asked = append(asked, string(raw))
		if len(asked) == 1 {
			_, _ = io.WriteString(w, `{"candidates":[{"content":{"role":"model","parts":[{"functionCall":{"name":"search_shop_knowledge","args":{"query":"batas bayar"}}}]},"finishReason":"STOP"}]}`)
			return
		}
		_, _ = io.WriteString(w, `{"candidates":[{"content":{"role":"model","parts":[{"text":"Batas bayarnya 24 jam ya, Kak."}]},"finishReason":"STOP"}]}`)
	}))
	defer gemini.Close()
	assistant := fakeAssistant(t, func(w http.ResponseWriter, r *http.Request, _ map[string]any) {
		_, _ = io.WriteString(w, `{"route":"knowledge","chunks":[{"source":"faq","id":"bayar-batas","title":"Batas bayar","text":"24 jam.","score":0.9}]}`)
	})
	shop := knowledgeShop(assistant.URL)
	text, err := newGeminiBrain("key", "", gemini.URL).think(context.Background(), "rules", "moment", shop.tools(),
		[]chatTurn{{customer: true, texts: []string{"berapa lama batas bayar?"}}},
		func(ctx context.Context, name string, input json.RawMessage) (string, bool) {
			return shop.run(ctx, nil, "bearer", name, input, &turn{})
		})
	if err != nil || text != "Batas bayarnya 24 jam ya, Kak." {
		t.Fatalf("answer %q, %v", text, err)
	}
	if len(asked) != 2 || !strings.Contains(asked[0], `"name":"search_shop_knowledge"`) || !strings.Contains(asked[1], "bayar-batas") {
		t.Fatalf("requests: %v", asked)
	}
}
