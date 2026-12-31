/* leptris_wasm.c — the WebAssembly bridge over libleptris.
 *
 * A contained C surface for emcc: documents live in a small
 * registry addressed by integer id (1-based; 0 = failure), and
 * every string result is a malloc'd NUL-terminated buffer the
 * host frees with leptris_wasm_free_str after reading.
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>

#include "leptris.h"
#include "leptris/error.h"
#include "leptris/descriptor.h"
#include "leptris/xquery/xquery.h"
#include "leptris/sax/sax.h"

#define LW_MAX_DOCS 64

static LeptrisDocument lw_docs[LW_MAX_DOCS];

/* A snapshot owns its JSON buffer; no document pointers cross the boundary.
 * Grow both the output and traversal stack on the heap so engine-supported
 * nesting does not consume the C/Wasm call stack. */
typedef struct {
    char* data;
    size_t length;
    size_t capacity;
} LwJson;

typedef struct {
    LeptrisNodeRef next_child;
    int has_child;
} LwTreeFrame;

static int lw_json_bytes(LwJson* out, const char* bytes, size_t length) {
    if (out->length == SIZE_MAX || length > SIZE_MAX - out->length - 1)
        return 0;
    size_t needed = out->length + length + 1;
    if (needed > out->capacity) {
        size_t capacity = out->capacity ? out->capacity : 256;
        while (capacity < needed) {
            if (capacity > SIZE_MAX / 2) {
                capacity = needed;
                break;
            }
            capacity *= 2;
        }
        char* data = (char*)realloc(out->data, capacity);
        if (!data) return 0;
        out->data = data;
        out->capacity = capacity;
    }
    memcpy(out->data + out->length, bytes, length);
    out->length += length;
    out->data[out->length] = '\0';
    return 1;
}

#define LW_JSON(out, literal) lw_json_bytes((out), (literal), sizeof(literal) - 1)

/* Escape every JSON control character, preserving the engine's UTF-8 bytes.
 * Exactly `length` bytes are written, so callers holding a (ptr, len)
 * span — the pull cursor's text events — never re-scan for a NUL. */
static int lw_json_string_body_n(LwJson* out, const char* value,
                                 size_t length) {
    static const char hex[] = "0123456789abcdef";
    if (!value && length) return 0;
    const unsigned char* cursor = (const unsigned char*)value;
    for (size_t i = 0; i < length; i++) {
        unsigned char c = cursor[i];
        if (c == '"' || c == '\\') {
            char escaped[2] = {'\\', (char)c};
            if (!lw_json_bytes(out, escaped, sizeof(escaped))) return 0;
        } else if (c < 0x20) {
            char escaped[6] = {'\\', 'u', '0', '0', hex[c >> 4], hex[c & 15]};
            if (!lw_json_bytes(out, escaped, sizeof(escaped))) return 0;
        } else if (!lw_json_bytes(out, (const char*)&c, 1)) {
            return 0;
        }
    }
    return 1;
}

/* NUL-terminated spelling of the escape above. */
static int lw_json_string_body(LwJson* out, const char* value) {
    if (!value) return 0;
    return lw_json_string_body_n(out, value, strlen(value));
}

static int lw_json_string(LwJson* out, const char* value) {
    return LW_JSON(out, "\"") && lw_json_string_body(out, value) &&
           LW_JSON(out, "\"");
}

static int lw_json_nullable_string(LwJson* out, const char* value) {
    return value ? lw_json_string(out, value) : LW_JSON(out, "null");
}

static int lw_json_number(LwJson* out, double value) {
    /* NaN/Infinity have no JSON literal (nodeset results carry NaN
     * in the number slot) — emit null and let the host decide. */
    if (value != value) return LW_JSON(out, "null");
    char buf[40];
    int n = snprintf(buf, sizeof buf, "%.17g", value);
    if (n <= 0) return 0;
    return lw_json_bytes(out, buf, (size_t)n);
}

static int lw_tree_attributes(LwJson* out, LeptrisElement element) {
    size_t count = leptris_element_attributes_raw(element, NULL, NULL, 0);
    if (!count) return LW_JSON(out, "[]");
    if (count > SIZE_MAX / sizeof(const char*) / 2) return 0;
    const char** names = (const char**)malloc(count * 2 * sizeof(*names));
    if (!names) return 0;
    const char** values = names + count;
    int ok = leptris_element_attributes_raw(element, names, values, count) == count;
    LeptrisAttribute attribute = leptris_element_first_attribute(element);
    if (ok) ok = LW_JSON(out, "[");
    for (size_t i = 0; ok && i < count; i++) {
        /* The raw view supplies source order and declaration qnames. Ordinary
         * values come directly from each attribute handle, which expands entity
         * references without imposing namespace lookup or prefix length limits.
         * The ordinary chain follows source order with declarations removed;
         * reject a disagreement rather than silently omit or mispair content.
         * Namespace declarations retain the engine's raw declaration value. */
        const char* value = NULL;
        const char* attr_ns = NULL;
        int declaration = names[i] && (strcmp(names[i], "xmlns") == 0 ||
                                       strncmp(names[i], "xmlns:", 6) == 0);
        if (names[i]) {
            if (declaration) {
                value = values[i];
            } else if (attribute) {
                const char* name = leptris_attribute_get_name(attribute);
                if (name && strcmp(name, names[i]) == 0) {
                    value = leptris_attribute_get_value(element, attribute);
                    /* ts#66: capture the resolved URI while the chain
                     * cursor still points at THIS pair. */
                    attr_ns = leptris_attribute_namespace_uri(attribute);
                    attribute = leptris_attribute_next(attribute);
                }
            }
        }
        if (i) ok = LW_JSON(out, ",");
        /* ts#66: the third slot carries the RESOLVED namespace URI
         * (leptris_attribute_namespace_uri) so attribute
         * classification matches element classification — the read
         * face stops forcing consumers to re-track xmlns
         * declarations. Declarations resolve to null (they ARE the
         * declarations); unpaired raw rows resolve to null rather
         * than guessing. */
        if (ok) ok = LW_JSON(out, "[") && lw_json_string(out, names[i]) &&
                     LW_JSON(out, ",") && lw_json_string(out, value) &&
                     LW_JSON(out, ",") &&
                     lw_json_nullable_string(out, attr_ns) &&
                     LW_JSON(out, "]");
    }
    if (attribute) ok = 0;
    if (ok) ok = LW_JSON(out, "]");
    free(names);
    return ok;
}

/* Write a leaf completely, or an element through the opening children array.
 * Unsupported kinds reject the snapshot instead of losing XML content. */
static int lw_tree_node_start(LwJson* out, LeptrisNodeRef node, int* element) {
    const char* kind;
    const char* text;
    *element = 0;
    switch (leptris_node_get_type(node)) {
    case LEPTRIS_NODE_TYPE_ELEMENT: {
        LeptrisElement elem = leptris_node_as_element(node);
        const char* local_name = NULL;
        const char* prefix = NULL;
        const char* uri = NULL;
        if (!elem) return 0;
        leptris_element_expanded_name(elem, &local_name, &prefix, &uri);
        if (!local_name) return 0;
        if (!LW_JSON(out, "{\"kind\":\"element\",\"name\":\"") ||
            (prefix && *prefix &&
             (!lw_json_string_body(out, prefix) || !LW_JSON(out, ":"))) ||
            !lw_json_string_body(out, local_name) ||
            !LW_JSON(out, "\",\"localName\":") ||
            !lw_json_string(out, local_name) ||
            !LW_JSON(out, ",\"prefix\":") ||
            !lw_json_nullable_string(out, prefix) ||
            !LW_JSON(out, ",\"namespaceURI\":") ||
            !lw_json_nullable_string(out, uri) ||
            !LW_JSON(out, ",\"attributes\":") ||
            !lw_tree_attributes(out, elem) ||
            !LW_JSON(out, ",\"children\":[")) return 0;
        *element = 1;
        return 1;
    }
    case LEPTRIS_NODE_TYPE_TEXT:
        kind = "text";
        text = leptris_text_node_get_content(node);
        break;
    case LEPTRIS_NODE_TYPE_CDATA:
        kind = "cdata";
        text = leptris_cdata_node_get_content(node);
        break;
    case LEPTRIS_NODE_TYPE_COMMENT:
        kind = "comment";
        text = leptris_comment_node_get_content(node);
        break;
    case LEPTRIS_NODE_TYPE_PI:
        text = leptris_pi_node_get_data(node);
        return LW_JSON(out, "{\"kind\":\"pi\",\"target\":") &&
               lw_json_string(out, leptris_pi_node_get_target(node)) &&
               LW_JSON(out, ",\"text\":") &&
               lw_json_string(out, text ? text : "") && LW_JSON(out, "}");
    case LEPTRIS_NODE_TYPE_ENTITY_REF:
        return LW_JSON(out, "{\"kind\":\"entity\",\"name\":") &&
               lw_json_string(out, leptris_entity_ref_node_name(node)) &&
               LW_JSON(out, "}");
    default:
        return 0;
    }
    return LW_JSON(out, "{\"kind\":") && lw_json_string(out, kind) &&
           LW_JSON(out, ",\"text\":") && lw_json_string(out, text) &&
           LW_JSON(out, "}");
}

/* Detached root-element snapshot. The caller frees it with free_str.
 * NULL means invalid/empty document, unsupported node, or allocation failure. */
char* leptris_wasm_tree(int id) {
    if (id < 1 || id > LW_MAX_DOCS || !lw_docs[id - 1]) return NULL;
    LeptrisDocument doc = lw_docs[id - 1];
    LeptrisNodeRef node = leptris_element_as_node(leptris_document_root(doc));
    if (!node) return NULL;
    LwJson out = {NULL, 0, 0};
    LwTreeFrame* stack = NULL;
    size_t depth = 0;
    size_t capacity = 0;
    for (;;) {
        int element;
        if (!lw_tree_node_start(&out, node, &element)) goto fail;
        if (element) {
            if (depth == capacity) {
                size_t next = capacity ? capacity * 2 : 16;
                if (capacity > SIZE_MAX / 2 || next > SIZE_MAX / sizeof(*stack))
                    goto fail;
                LwTreeFrame* frames = (LwTreeFrame*)realloc(stack, next * sizeof(*stack));
                if (!frames) goto fail;
                stack = frames;
                capacity = next;
            }
            stack[depth].next_child = leptris_node_first_child(node);
            stack[depth].has_child = 0;
            depth++;
        }
        while (depth) {
            LwTreeFrame* frame = &stack[depth - 1];
            if (frame->next_child) {
                node = frame->next_child;
                frame->next_child = leptris_node_next_sibling(node);
                if (frame->has_child && !LW_JSON(&out, ",")) goto fail;
                frame->has_child = 1;
                break;
            }
            if (!LW_JSON(&out, "]}")) goto fail;
            depth--;
        }
        if (!depth) break;
    }
    free(stack);
    return out.data;
fail:
    free(stack);
    free(out.data);
    return NULL;
}

/* ---- compact binary tree snapshot (leptris-ts#158) -----------------
 * Same detached node graph as the JSON snapshot above, encoded as a flat
 * record stream plus a contiguous UTF-8 string blob. The JSON export
 * escapes every string byte and makes the host run JSON.parse over the
 * whole tree; the binary layout writes raw UTF-8 bytes and fixed-width
 * little-endian integers so the host decodes the string blob once
 * (TextDecoder) and builds the JS objects directly. This is the
 * treeSync() path; leptris_wasm_tree() stays the JSON export (raw
 * wasm-module consumers and tests use it directly).
 *
 * Layout (little-endian):
 *   header: u32 struct_len, u32 str_len, u32 flags (bit 0 = all ASCII)
 *   struct: records:
 *     u8 kind: 0 end-children, 1 element, 2 text, 3 cdata, 4 comment,
 *              5 pi, 6 entity
 *     string ref: u32 offset, u32 length (offset 0xFFFFFFFF = null)
 *     element: prefix ref, localName ref, namespaceURI ref,
 *              u32 attr_count, attr_count x (name ref, value ref, ns ref)
 *     text/cdata/comment: text ref
 *     pi: target ref, text ref
 *     entity: name ref
 *   strings: concatenated UTF-8 bytes referenced by the refs.
 *
 * A NULL string ref is distinct from an empty string (offset valid,
 * length 0); the attribute rules (raw declaration values, resolved
 * namespace URI, source order) mirror lw_tree_attributes exactly. */
typedef struct {
    LwJson nodes;
    LwJson strings;
    int all_ascii;
} LwBin;

static int lw_bin_u8(LwBin* out, uint8_t value) {
    return lw_json_bytes(&out->nodes, (const char*)&value, 1);
}

static int lw_bin_u32(LwBin* out, uint32_t value) {
    unsigned char bytes[4];
    bytes[0] = (unsigned char)(value & 0xffu);
    bytes[1] = (unsigned char)((value >> 8) & 0xffu);
    bytes[2] = (unsigned char)((value >> 16) & 0xffu);
    bytes[3] = (unsigned char)((value >> 24) & 0xffu);
    return lw_json_bytes(&out->nodes, (const char*)bytes, sizeof bytes);
}

static int lw_bin_string_ref(LwBin* out, const char* value, int nullable) {
    if (!value) {
        if (!nullable) return 0;
        return lw_bin_u32(out, 0xFFFFFFFFu) && lw_bin_u32(out, 0);
    }
    size_t length = 0;
    while (value[length]) {
        if ((unsigned char)value[length] & 0x80) out->all_ascii = 0;
        length++;
    }
    if (length > SIZE_MAX - out->strings.length) return 0;
    if (!lw_bin_u32(out, (uint32_t)out->strings.length) ||
        !lw_bin_u32(out, (uint32_t)length))
        return 0;
    return lw_json_bytes(&out->strings, value, length);
}

static int lw_tree_attributes_bin(LwBin* out, LeptrisElement element) {
    size_t count = leptris_element_attributes_raw(element, NULL, NULL, 0);
    if (!lw_bin_u32(out, (uint32_t)count)) return 0;
    if (!count) return 1;
    if (count > SIZE_MAX / sizeof(const char*) / 2) return 0;
    const char** names = (const char**)malloc(count * 2 * sizeof(*names));
    if (!names) return 0;
    const char** values = names + count;
    int ok = leptris_element_attributes_raw(element, names, values, count) == count;
    LeptrisAttribute attribute = leptris_element_first_attribute(element);
    for (size_t i = 0; ok && i < count; i++) {
        const char* value = NULL;
        const char* attr_ns = NULL;
        int declaration = names[i] && (strcmp(names[i], "xmlns") == 0 ||
                                       strncmp(names[i], "xmlns:", 6) == 0);
        if (names[i]) {
            if (declaration) {
                value = values[i];
            } else if (attribute) {
                const char* name = leptris_attribute_get_name(attribute);
                if (name && strcmp(name, names[i]) == 0) {
                    value = leptris_attribute_get_value(element, attribute);
                    attr_ns = leptris_attribute_namespace_uri(attribute);
                    attribute = leptris_attribute_next(attribute);
                }
            }
        }
        if (ok) ok = lw_bin_string_ref(out, names[i], 0) &&
                     lw_bin_string_ref(out, value, 0) &&
                     lw_bin_string_ref(out, attr_ns, 1);
    }
    if (attribute) ok = 0;
    free(names);
    return ok;
}

/* Write a leaf completely, or an element through its attribute table
 * (children follow as subsequent records, closed by kind 0). */
static int lw_tree_node_bin(LwBin* out, LeptrisNodeRef node, int* element) {
    *element = 0;
    switch (leptris_node_get_type(node)) {
    case LEPTRIS_NODE_TYPE_ELEMENT: {
        LeptrisElement elem = leptris_node_as_element(node);
        const char* local_name = NULL;
        const char* prefix = NULL;
        const char* uri = NULL;
        if (!elem) return 0;
        leptris_element_expanded_name(elem, &local_name, &prefix, &uri);
        if (!local_name) return 0;
        if (!lw_bin_u8(out, 1) ||
            !lw_bin_string_ref(out, prefix, 1) ||
            !lw_bin_string_ref(out, local_name, 0) ||
            !lw_bin_string_ref(out, uri, 1) ||
            !lw_tree_attributes_bin(out, elem)) return 0;
        *element = 1;
        return 1;
    }
    case LEPTRIS_NODE_TYPE_TEXT:
        return lw_bin_u8(out, 2) &&
               lw_bin_string_ref(out, leptris_text_node_get_content(node), 0);
    case LEPTRIS_NODE_TYPE_CDATA:
        return lw_bin_u8(out, 3) &&
               lw_bin_string_ref(out, leptris_cdata_node_get_content(node), 0);
    case LEPTRIS_NODE_TYPE_COMMENT:
        return lw_bin_u8(out, 4) &&
               lw_bin_string_ref(out, leptris_comment_node_get_content(node), 0);
    case LEPTRIS_NODE_TYPE_PI: {
        const char* text = leptris_pi_node_get_data(node);
        return lw_bin_u8(out, 5) &&
               lw_bin_string_ref(out, leptris_pi_node_get_target(node), 0) &&
               lw_bin_string_ref(out, text ? text : "", 0);
    }
    case LEPTRIS_NODE_TYPE_ENTITY_REF:
        return lw_bin_u8(out, 6) &&
               lw_bin_string_ref(out, leptris_entity_ref_node_name(node), 0);
    default:
        return 0;
    }
}

/* Detached root-element snapshot in the binary layout above. The caller
 * frees it with free_str. NULL means invalid/empty document, unsupported
 * node, or allocation failure — the same contract as leptris_wasm_tree. */
char* leptris_wasm_tree_bin(int id) {
    if (id < 1 || id > LW_MAX_DOCS || !lw_docs[id - 1]) return NULL;
    LeptrisDocument doc = lw_docs[id - 1];
    LeptrisNodeRef node = leptris_element_as_node(leptris_document_root(doc));
    if (!node) return NULL;
    LwBin out;
    memset(&out, 0, sizeof out);
    out.all_ascii = 1;
    LwTreeFrame* stack = NULL;
    size_t depth = 0;
    size_t capacity = 0;
    char* data = NULL;
    for (;;) {
        int element;
        if (!lw_tree_node_bin(&out, node, &element)) goto done;
        if (element) {
            if (depth == capacity) {
                size_t next = capacity ? capacity * 2 : 16;
                if (capacity > SIZE_MAX / 2 || next > SIZE_MAX / sizeof(*stack))
                    goto done;
                LwTreeFrame* frames = (LwTreeFrame*)realloc(stack, next * sizeof(*stack));
                if (!frames) goto done;
                stack = frames;
                capacity = next;
            }
            stack[depth].next_child = leptris_node_first_child(node);
            stack[depth].has_child = 0;
            depth++;
        }
        while (depth) {
            LwTreeFrame* frame = &stack[depth - 1];
            if (frame->next_child) {
                node = frame->next_child;
                frame->next_child = leptris_node_next_sibling(node);
                break;
            }
            if (!lw_bin_u8(&out, 0)) goto done;
            depth--;
        }
        if (!depth) break;
    }
    {
        size_t nodes_len = out.nodes.length;
        size_t strings_len = out.strings.length;
        if (strings_len > SIZE_MAX - 12 ||
            nodes_len > SIZE_MAX - 12 - strings_len)
            goto done;
        size_t total = 12 + nodes_len + strings_len;
        data = (char*)malloc(total);
        if (!data) goto done;
        unsigned char* head = (unsigned char*)data;
        head[0] = (unsigned char)(nodes_len & 0xffu);
        head[1] = (unsigned char)((nodes_len >> 8) & 0xffu);
        head[2] = (unsigned char)((nodes_len >> 16) & 0xffu);
        head[3] = (unsigned char)((nodes_len >> 24) & 0xffu);
        head[4] = (unsigned char)(strings_len & 0xffu);
        head[5] = (unsigned char)((strings_len >> 8) & 0xffu);
        head[6] = (unsigned char)((strings_len >> 16) & 0xffu);
        head[7] = (unsigned char)((strings_len >> 24) & 0xffu);
        head[8] = out.all_ascii ? 1u : 0u;
        head[9] = 0;
        head[10] = 0;
        head[11] = 0;
        if (nodes_len) memcpy(data + 12, out.nodes.data, nodes_len);
        if (strings_len) memcpy(data + 12 + nodes_len, out.strings.data, strings_len);
    }
done:
    free(stack);
    free(out.nodes.data);
    free(out.strings.data);
    return data;
}

static int lw_slot(void) {
    for (int i = 0; i < LW_MAX_DOCS; i++)
        if (!lw_docs[i]) return i + 1;
    return 0;
}

/* Parse with LEPTRIS_PARSE_* flags (leptris:2607 strict WF: 512). The
 * default entry keeps flags == 0. On failure returns 0 and the error
 * channel (last_error / last_error_position) names the violation. */
int leptris_wasm_load_flags(const char* xml, size_t len, int flags) {
    int id = lw_slot();
    if (!id) return 0;
    LeptrisStatus st = LEPTRIS_OK;
    LeptrisDocument d =
        leptris_parse_string_flags(xml, len, (LeptrisParseFlags)flags, &st);
    if (!d) return 0;
    lw_docs[id - 1] = d;
    return id;
}

int leptris_wasm_load(const char* xml, size_t len) {
    return leptris_wasm_load_flags(xml, len, 0);
}

/* Serialize; NULL + the error channel on failure. */
char* leptris_wasm_xml(int id) {
    if (id < 1 || id > LW_MAX_DOCS || !lw_docs[id - 1]) return NULL;
    return leptris_document_serialize(lw_docs[id - 1], NULL);
}

size_t leptris_wasm_xml_len(int id) {
    char* s = leptris_wasm_xml(id);
    if (!s) return 0;
    size_t n = strlen(s);
    free(s);
    return n;
}

/* XPath string evaluation (nodesets: first node's string-value). */
char* leptris_wasm_xpath(int id, const char* expr) {
    if (id < 1 || id > LW_MAX_DOCS || !lw_docs[id - 1] || !expr)
        return NULL;
    LeptrisXPathResult r =
        leptris_xpath_eval(lw_docs[id - 1], NULL, expr);
    if (!r) return NULL;
    char* s = leptris_xpath_result_string(r);
    leptris_xpath_result_free(r);
    return s;
}

/* Full result shape as JSON: {kind, string, boolean, number, nodes}.
 * kind is the engine's LeptrisXPathResultType (0 nodeset, 1 boolean,
 * 2 number, 3 string, 4 function item); nodes rows carry name/value
 * string pairs in document order for nodeset results. NULL on
 * allocation failure. The result handle stays the caller's. */
static char* lw_xpath_result_json(LeptrisXPathResult r) {
    LwJson out = {NULL, 0, 0};
    char* sv = leptris_xpath_result_string(r);
    int ok = LW_JSON(&out, "{\"kind\":") &&
             lw_json_number(&out, (double)leptris_xpath_result_type(r)) &&
             LW_JSON(&out, ",\"string\":") &&
             lw_json_string(&out, sv ? sv : "") &&
             LW_JSON(&out, ",\"boolean\":") &&
             (leptris_xpath_result_boolean(r) ? LW_JSON(&out, "true")
                                              : LW_JSON(&out, "false")) &&
             LW_JSON(&out, ",\"number\":") &&
             lw_json_number(&out, leptris_xpath_result_number(r)) &&
             LW_JSON(&out, ",\"nodes\":[");
    free(sv);
    size_t count = ok ? leptris_xpath_result_count(r) : 0;
    for (size_t i = 0; ok && i < count; i++) {
        const char* name = leptris_xpath_result_node_name(r, i);
        const char* value = leptris_xpath_result_node_value(r, i);
        ok = (i ? LW_JSON(&out, ",") : 1) &&
             LW_JSON(&out, "{\"name\":") &&
             lw_json_nullable_string(&out, name) &&
             LW_JSON(&out, ",\"value\":") &&
             lw_json_nullable_string(&out, value) &&
             LW_JSON(&out, ",\"kind\":") &&
             lw_json_number(&out,
                 (double)leptris_xpath_result_node_kind(r, i)) &&
             LW_JSON(&out, "}");
    }
    if (!ok || !LW_JSON(&out, "]}")) {
        free(out.data);
        return NULL;
    }
    return out.data;
}

/* The shape above for an ad-hoc XPath expression. NULL on evaluation
 * failure (leptris_wasm_last_error says why) or allocation failure. */
char* leptris_wasm_xpath_full(int id, const char* expr) {
    if (id < 1 || id > LW_MAX_DOCS || !lw_docs[id - 1] || !expr)
        return NULL;
    LeptrisXPathResult r =
        leptris_xpath_eval(lw_docs[id - 1], NULL, expr);
    if (!r) return NULL;
    char* json = lw_xpath_result_json(r);
    leptris_xpath_result_free(r);
    return json;
}

void leptris_wasm_close(int id) {
    if (id < 1 || id > LW_MAX_DOCS) return;
    if (lw_docs[id - 1]) {
        leptris_document_free(lw_docs[id - 1]);
        lw_docs[id - 1] = NULL;
    }
}

void leptris_wasm_free_str(char* s) { free(s); }

const char* leptris_wasm_last_error(void) {
    return leptris_last_error();
}

void leptris_wasm_last_error_position(int* line, int* column) {
    leptris_last_error_position(line, column);
}

const char* leptris_wasm_version(void) {
    return leptris_version();
}

/* ---- write face (leptris-ts: create/set/attach through the shim) --
 * Node handles are raw engine ADDRESSES passed as uint32 (the
 * #1854/#408 address-based faces — no pointer wrappers cross the
 * boundary). Addresses are opaque to the host; a 0 return means
 * failure and leptris_wasm_last_error explains it. */

uintptr_t leptris_wasm_create_element(int id, const char* name) {
    if (id < 1 || id > LW_MAX_DOCS || !lw_docs[id - 1] || !name) return 0;
    LeptrisElement e = leptris_element_create(lw_docs[id - 1], name);
    return (uintptr_t)e;
}

uintptr_t leptris_wasm_create_text(int id, const char* text) {
    if (id < 1 || id > LW_MAX_DOCS || !lw_docs[id - 1] || !text) return 0;
    return (uintptr_t)leptris_text_node_create(lw_docs[id - 1], text);
}

int leptris_wasm_set_attribute(uint32_t elem, const char* name,
                               const char* value) {
    if (!elem || !name || !value) return -1;
    return (int)leptris_element_set_attribute((LeptrisElement)elem, name,
                                              value);
}

/* Attach `child` under `parent` (same document), writing the
 * EFFECTIVE installed address (adoption by copy for foreign nodes,
 * #1528) through `installed` when non-NULL. Returns the engine
 * status. */
int leptris_wasm_add_child(uint32_t parent, uint32_t child,
                           uint32_t* installed) {
    if (!parent || !child) return -1;
    uintptr_t installed_addr = 0;
    LeptrisStatus st = leptris_element_add_child_addr_installed(
        parent, child, &installed_addr);
    if (st == LEPTRIS_OK && installed) *installed = (uint32_t)installed_addr;
    return (int)st;
}

int leptris_wasm_set_root(int id, uint32_t elem) {
    if (id < 1 || id > LW_MAX_DOCS || !lw_docs[id - 1] || !elem) return -1;
    return (int)leptris_document_set_root(lw_docs[id - 1],
                                          (LeptrisElement)elem);
}

/* ---- validation faces (leptris-ts#92): XSD 1.1 + ISO Schematron ----
 * Schemas live in their own registries addressed by 1-based ids
 * (0 = failure), mirroring the document registry. Instances are
 * documents already registered by leptris_wasm_load. Schema-owned
 * error strings are copied out so the host frees with free_str
 * without touching engine lifetimes. */

#define LW_MAX_SCHEMAS 16

static LeptrisXsdSchema lw_xsd[LW_MAX_SCHEMAS];
static LeptrisSchematron lw_sch[LW_MAX_SCHEMAS];

static char* lw_strdup(const char* s) {
    size_t n = strlen(s) + 1;
    char* out = (char*)malloc(n);
    if (out) memcpy(out, s, n);
    return out;
}

static LeptrisXsdSchema lw_xsd_at(int id) {
    if (id < 1 || id > LW_MAX_SCHEMAS) return NULL;
    return lw_xsd[id - 1];
}

static LeptrisSchematron lw_sch_at(int id) {
    if (id < 1 || id > LW_MAX_SCHEMAS) return NULL;
    return lw_sch[id - 1];
}

static LeptrisDocument lw_doc_at(int id) {
    if (id < 1 || id > LW_MAX_DOCS) return NULL;
    return lw_docs[id - 1];
}

/* ---- engine faces (leptris-ts#135) ---------------------------------
 * Low-level engine faces downstream bindings consume directly:
 * HTML parse (WHATWG + html4 lanes), serialize-with-options
 * (indent + xml_declaration + expand_empty), the content digest as a
 * hex string, and the root's live node handle. */

/* Parse HTML: mode 0 = WHATWG (leptris_parse_html_string), mode 1 =
 * html4/libxml2 compatibility lane (leptris_parse_html4_string).
 * Registers the document in the registry and returns its id; 0 =
 * failure (last_error explains). */
int leptris_wasm_parse_html(const char* html, size_t len, int mode) {
    int id = lw_slot();
    if (!id || !html) return 0;
    LeptrisStatus st = LEPTRIS_OK;
    LeptrisDocument d = mode == 1
        ? leptris_parse_html4_string(html, len, &st)
        : leptris_parse_html_string(html, len, &st);
    if (!d) return 0;
    lw_docs[id - 1] = d;
    return id;
}

/* Serialize with emitter options: indent (0 = compact, >0 spaces per
 * level), xml_declaration (1 = emit <?xml ...?>), expand_empty
 * (1 = <a></a> instead of <a/>). NULL = invalid id or failure. */
char* leptris_wasm_xml_with_options(int id, int indent, int xml_declaration,
                                    int expand_empty) {
    LeptrisDocument doc = lw_doc_at(id);
    if (!doc) return NULL;
    LeptrisSerializeOptions opts;
    memset(&opts, 0, sizeof(opts));
    opts.indent = indent;
    opts.xml_declaration = xml_declaration;
    opts.encoding = "UTF-8";
    LeptrisSerializeExtOptions ext;
    memset(&ext, 0, sizeof(ext));
    ext.expand_empty = expand_empty;
    char* out = leptris_document_serialize_ext_sized(doc, &opts, &ext,
                                                     sizeof(ext));
    if (!out) return NULL;
    char* copy = lw_strdup(out);
    leptris_free_string(out);
    return copy;
}

/* The engine's 64-bit content-defined Merkle digest as a 16-char
 * lowercase hex string (flags: 1 = drop whitespace-only text,
 * 2 = attribute order is identity). NULL = invalid id/handle. */
static char* lw_digest_hex(uint64_t d) {
    char buf[17];
    snprintf(buf, sizeof buf, "%016llx", (unsigned long long)d);
    return lw_strdup(buf);
}

char* leptris_wasm_digest(int id, int flags) {
    LeptrisDocument doc = lw_doc_at(id);
    if (!doc) return NULL;
    LeptrisNodeRef root = leptris_element_as_node(leptris_document_root(doc));
    if (!root) return NULL;
    return lw_digest_hex(leptris_node_digest(root, (LeptrisDigestFlags)flags));
}

char* leptris_wasm_node_digest(uint32_t node, int flags) {
    if (!node) return NULL;
    return lw_digest_hex(
        leptris_node_digest((LeptrisNodeRef)(uintptr_t)node,
                            (LeptrisDigestFlags)flags));
}

/* The root element's live node handle (an engine address; 0 when the
 * document has no root). */
uintptr_t leptris_wasm_root_handle(int id) {
    LeptrisDocument doc = lw_doc_at(id);
    if (!doc) return 0;
    return (uintptr_t)leptris_document_root(doc);
}

/* Compile XSD schema text. The engine hands back an error-carrying
 * handle for a malformed schema (xsd_error says why); it is still
 * registered so the host can read the detail and free it. */
int leptris_wasm_xsd_compile(const char* text, size_t len) {
    if (!text || !len) return 0;
    int id = 0;
    for (int i = 0; i < LW_MAX_SCHEMAS; i++)
        if (!lw_xsd[i]) { id = i + 1; break; }
    if (!id) return 0;
    LeptrisXsdSchema s = leptris_xsd_compile(text, len, NULL);
    if (!s) return 0;
    lw_xsd[id - 1] = s;
    return id;
}

void leptris_wasm_xsd_close(int id) {
    if (id < 1 || id > LW_MAX_SCHEMAS) return;
    if (lw_xsd[id - 1]) {
        leptris_xsd_free(lw_xsd[id - 1]);
        lw_xsd[id - 1] = NULL;
    }
}

/* Compile error detail (NULL when the schema is valid or the id is
 * stale). Malloc'd; the host frees with free_str. */
char* leptris_wasm_xsd_error(int id) {
    LeptrisXsdSchema s = lw_xsd_at(id);
    const char* e = s ? leptris_xsd_error(s) : NULL;
    return e ? lw_strdup(e) : NULL;
}

/* Effective XSD version ("1.1" or "1.0"); NULL on a stale id. */
char* leptris_wasm_xsd_version(int id) {
    LeptrisXsdSchema s = lw_xsd_at(id);
    const char* v = s ? leptris_xsd_version(s) : NULL;
    return v ? lw_strdup(v) : NULL;
}

int leptris_wasm_xsd_declaration_count(int id) {
    LeptrisXsdSchema s = lw_xsd_at(id);
    return s ? (int)leptris_xsd_declaration_count(s) : -1;
}

/* -1 = unknown built-in name (no schema involved). */
int leptris_wasm_xsd_builtin_valid(const char* builtin,
                                   const char* lexical) {
    if (!builtin || !lexical) return -1;
    return leptris_xsd_builtin_valid(builtin, lexical);
}

/* -1 = unknown simpleType or stale schema id. */
int leptris_wasm_xsd_simple_valid(int id, const char* type_name,
                                  const char* lexical) {
    LeptrisXsdSchema s = lw_xsd_at(id);
    if (!s || !type_name || !lexical) return -1;
    return leptris_xsd_simple_valid(s, type_name, lexical);
}

/* Instance validation. -1 = stale schema or document id. */
int leptris_wasm_xsd_validate(int id, int doc_id) {
    LeptrisXsdSchema s = lw_xsd_at(id);
    LeptrisDocument doc = lw_doc_at(doc_id);
    if (!s || !doc) return -1;
    return leptris_xsd_validate(s, doc);
}

/* Structured findings of the LAST validate call as a JSON array of
 * {kind, component, line, column, message} rows (#1841 report
 * shape). "[]" when the document was valid; NULL on a stale id or
 * allocation failure. */
char* leptris_wasm_xsd_error_report(int id) {
    LeptrisXsdSchema s = lw_xsd_at(id);
    if (!s) return NULL;
    const LeptrisXsdErrorRecord* rows = NULL;
    size_t n = leptris_xsd_error_report(s, &rows);
    LwJson out = {NULL, 0, 0};
    int ok = LW_JSON(&out, "[");
    for (size_t i = 0; ok && i < n; i++) {
        ok = (i ? LW_JSON(&out, ",") : 1) &&
             LW_JSON(&out, "{\"kind\":") &&
             lw_json_nullable_string(&out, rows[i].kind) &&
             LW_JSON(&out, ",\"component\":") &&
             lw_json_nullable_string(&out, rows[i].component) &&
             LW_JSON(&out, ",\"line\":") &&
             lw_json_number(&out, (double)rows[i].line) &&
             LW_JSON(&out, ",\"column\":") &&
             lw_json_number(&out, (double)rows[i].column) &&
             LW_JSON(&out, ",\"message\":") &&
             lw_json_nullable_string(&out, rows[i].message) &&
             LW_JSON(&out, "}");
    }
    if (!ok || !LW_JSON(&out, "]")) {
        free(out.data);
        return NULL;
    }
    return out.data;
}

/* Compile Schematron schema text; @p phase (NULL or empty) keeps
 * every pattern. NULL return = compile failure (detail via
 * leptris_wasm_last_error — the engine reports through the
 * thread-local channel). */
int leptris_wasm_schematron_compile(const char* text, size_t len,
                                    const char* phase) {
    if (!text || !len) return 0;
    int id = 0;
    for (int i = 0; i < LW_MAX_SCHEMAS; i++)
        if (!lw_sch[i]) { id = i + 1; break; }
    if (!id) return 0;
    LeptrisSchematron s =
        leptris_schematron_parse_phase(text, len, phase, NULL);
    if (!s) return 0;
    lw_sch[id - 1] = s;
    return id;
}

void leptris_wasm_schematron_close(int id) {
    if (id < 1 || id > LW_MAX_SCHEMAS) return;
    if (lw_sch[id - 1]) {
        leptris_schematron_free(lw_sch[id - 1]);
        lw_sch[id - 1] = NULL;
    }
}

/* Schema-level error detail (NULL when none or the id is stale). */
char* leptris_wasm_schematron_error(int id) {
    LeptrisSchematron s = lw_sch_at(id);
    const char* e = s ? leptris_schematron_error(s) : NULL;
    return e ? lw_strdup(e) : NULL;
}

/* Validity = zero failed asserts. -1 = stale schema or document id
 * (the engine folds bad args into 0; the shim separates them). */
int leptris_wasm_schematron_valid(int id, int doc_id) {
    LeptrisSchematron s = lw_sch_at(id);
    LeptrisDocument doc = lw_doc_at(doc_id);
    if (!s || !doc) return -1;
    return leptris_schematron_valid(s, doc);
}

/* The SVRL report serialized to XML (malloc'd, freed with free_str),
 * or NULL on failure. The engine's report document is freed here —
 * no DOM handles cross the boundary. */
char* leptris_wasm_schematron_validate(int id, int doc_id) {
    LeptrisSchematron s = lw_sch_at(id);
    LeptrisDocument doc = lw_doc_at(doc_id);
    if (!s || !doc) return NULL;
    LeptrisDocument svrl = leptris_schematron_validate(s, doc);
    if (!svrl) return NULL;
    char* xml = leptris_document_serialize(svrl, NULL);
    leptris_document_free(svrl);
    return xml;
}

/* ---- canonicalization face (leptris-ts#105) ------------------------
 * Byte-parity with the native Document#canonicalize faces: the
 * engine's extended entry (version + mode + inclusive prefixes +
 * comments toggle) covers the whole ruby surface. The engine string
 * is copied out so the host frees with free_str without touching
 * engine lifetimes. @p inclusive_ns_prefixes is a host-built
 * NULL-terminated prefix array read only during the call (NULL when
 * unused). NULL return = failure (leptris_wasm_last_error says why)
 * or a stale document id. */
char* leptris_wasm_c14n(int id, int version, int mode,
                        const char** inclusive_ns_prefixes,
                        int with_comments) {
    LeptrisDocument doc = lw_doc_at(id);
    if (!doc) return NULL;
    char* out = leptris_c14n_canonicalize_ex(doc, version,
                                             (LeptrisC14NMode)mode,
                                             inclusive_ns_prefixes,
                                             with_comments);
    if (!out) return NULL;
    char* copy = lw_strdup(out);
    leptris_free_string(out);
    return copy;
}

/* ---- tree diff face (leptris-ts#105) -------------------------------
 * Digest-pruned ordered edit script between two registered
 * documents (lane 17). Diffs live in their own registry addressed
 * by 1-based ids (0 = failure), mirroring the schema registries;
 * the op strings stay engine-owned inside the handle, so the host
 * reads them through the accessor calls below and frees with
 * diff_close. */

#define LW_MAX_DIFFS 16

static LeptrisDiff lw_diffs[LW_MAX_DIFFS];

/* flags: LEPTRIS_DIFF_IGNORE_WS_TEXT (1) folds ws-only text away. */
int leptris_wasm_diff_open(int doc_a, int doc_b, int flags) {
    LeptrisDocument da = lw_doc_at(doc_a);
    LeptrisDocument db = lw_doc_at(doc_b);
    if (!da || !db) return 0;
    for (int i = 0; i < LW_MAX_DIFFS; i++) {
        if (lw_diffs[i]) continue;
        LeptrisDiff d = leptris_diff(da, db, (LeptrisDiffFlags)flags, NULL);
        if (!d) return 0;
        lw_diffs[i] = d;
        return i + 1;
    }
    return 0;
}

void leptris_wasm_diff_close(int id) {
    if (id < 1 || id > LW_MAX_DIFFS) return;
    if (lw_diffs[id - 1]) {
        leptris_diff_free(lw_diffs[id - 1]);
        lw_diffs[id - 1] = NULL;
    }
}

static LeptrisDiff lw_diff_at(int id) {
    if (id < 1 || id > LW_MAX_DIFFS) return NULL;
    return lw_diffs[id - 1];
}

/* Op kinds as the ruby binding names them (Diff::OP_TYPES). */
static const char* lw_diff_op_kind_name(int type) {
    switch (type) {
    case 1: return "insert";
    case 2: return "delete";
    case 3: return "update_text";
    case 4: return "update_attr";
    default: return "unknown";
    }
}

/* The op list as a JSON array of {type, name, path, before, after}
 * rows in document order — the ruby Diff#ops shape with string
 * kinds. "[]" for an identical pair; NULL on a stale id or
 * allocation failure. */
char* leptris_wasm_diff_ops(int id) {
    LeptrisDiff d = lw_diff_at(id);
    if (!d) return NULL;
    LwJson out = {NULL, 0, 0};
    int ok = LW_JSON(&out, "[");
    size_t n = ok ? leptris_diff_op_count(d) : 0;
    for (size_t i = 0; ok && i < n; i++) {
        ok = (i ? LW_JSON(&out, ",") : 1) &&
             LW_JSON(&out, "{\"type\":") &&
             lw_json_string(&out,
                 lw_diff_op_kind_name((int)leptris_diff_op_type(d, i))) &&
             LW_JSON(&out, ",\"name\":") &&
             lw_json_nullable_string(&out, leptris_diff_op_name(d, i)) &&
             LW_JSON(&out, ",\"path\":") &&
             lw_json_nullable_string(&out, leptris_diff_op_path(d, i)) &&
             LW_JSON(&out, ",\"before\":") &&
             lw_json_nullable_string(&out, leptris_diff_op_before(d, i)) &&
             LW_JSON(&out, ",\"after\":") &&
             lw_json_nullable_string(&out, leptris_diff_op_after(d, i)) &&
             LW_JSON(&out, "}");
    }
    if (!ok || !LW_JSON(&out, "]")) {
        free(out.data);
        return NULL;
    }
    return out.data;
}

/* The engine's line-per-op serialization. Copied out of the
 * engine-owned buffer; NULL on a stale id or failure. */
char* leptris_wasm_diff_serialize(int id) {
    LeptrisDiff d = lw_diff_at(id);
    if (!d) return NULL;
    char* text = leptris_diff_serialize(d);
    if (!text) return NULL;
    char* copy = lw_strdup(text);
    leptris_free_string(text);
    return copy;
}

/* ---- descriptor plan walk face (leptris-ts#105) --------------------
 * The #1039 tree-shaped materialization: hosts compile a plan tree
 * once through the spec builder below, then walk whole subtrees in
 * ONE native pass. Plans live in their own registry addressed by
 * 1-based ids (16 live plans), mirroring the schema registries.
 *
 * Spec builder protocol (one crossing per row — compilation is
 * one-time per descriptor, matching the bindings' build-once law):
 * plan_spec_new hands out a spec slot, add_plan/add_attr/add_child
 * append rows (returning 0-based indices), add_predicate attaches
 * #1272 filters to a row, plan_build compiles into the registry and
 * consumes the spec slot (also on failure — rebuild the spec to
 * retry). Every string is deep-copied at the add_* call, so JS
 * buffers can be freed immediately. The engine deep-copies again
 * at leptris_plan_build; the spec's copies die with the spec. */

#define LW_MAX_PLANS 16

static LeptrisPlan lw_plans[LW_MAX_PLANS];

static LeptrisPlan lw_plan_at(uint32_t id) {
    if (id < 1 || id > LW_MAX_PLANS) return NULL;
    return lw_plans[id - 1];
}

typedef struct {
    char* wire_name;
    char* expected_value;
} LwPred;

typedef struct {
    char* wire_name;
    int kind;
    int type_tag;
    int child_plan_index; /* child rows only */
    int ns_form;
    int pad0; /* child rows only (#1552 wildcard explicit-ns mark) */
    char* ns_uri;
    char* ns_prefix;
    LwPred* preds;
    int pred_count;
    int pred_cap;
} LwPlanRow;

typedef struct {
    char* element_name;
    int ns_form;
    char* ns_uri;
    char* ns_prefix;
    int flags;
    LwPlanRow* attrs;
    int attr_count;
    int attr_cap;
    LwPlanRow* children;
    int child_count;
    int child_cap;
} LwSpecPlan;

typedef struct {
    LwSpecPlan* plans;
    int plan_count;
    int plan_cap;
} LwSpec;

static LwSpec* lw_specs[LW_MAX_PLANS];

static LwSpec* lw_spec_at(uint32_t id) {
    if (id < 1 || id > LW_MAX_PLANS) return NULL;
    return lw_specs[id - 1];
}

static void lw_free_spec(LwSpec* s) {
    if (!s) return;
    for (int i = 0; i < s->plan_count; i++) {
        LwSpecPlan* p = &s->plans[i];
        free(p->element_name);
        free(p->ns_uri);
        free(p->ns_prefix);
        for (int side = 0; side < 2; side++) {
            LwPlanRow* rows = side ? p->children : p->attrs;
            int count = side ? p->child_count : p->attr_count;
            for (int j = 0; j < count; j++) {
                free(rows[j].wire_name);
                free(rows[j].ns_uri);
                free(rows[j].ns_prefix);
                for (int k = 0; k < rows[j].pred_count; k++) {
                    free(rows[j].preds[k].wire_name);
                    free(rows[j].preds[k].expected_value);
                }
                free(rows[j].preds);
            }
            free(rows);
        }
    }
    free(s->plans);
    free(s);
}

static LwPlanRow* lw_spec_row_append(LwPlanRow** rows, int* count, int* cap) {
    if (*count == *cap) {
        int next = *cap ? *cap * 2 : 4;
        LwPlanRow* grown =
            (LwPlanRow*)realloc(*rows, (size_t)next * sizeof(**rows));
        if (!grown) return NULL;
        *rows = grown;
        *cap = next;
    }
    LwPlanRow* row = &(*rows)[*count];
    memset(row, 0, sizeof(*row));
    (*count)++;
    return row;
}

uint32_t leptris_wasm_plan_spec_new(void) {
    for (int i = 0; i < LW_MAX_PLANS; i++) {
        if (lw_specs[i]) continue;
        lw_specs[i] = (LwSpec*)calloc(1, sizeof(LwSpec));
        return lw_specs[i] ? (uint32_t)(i + 1) : 0;
    }
    return 0;
}

/* Append one element plan; returns its 0-based index (the value
 * child rows reference as child_plan_index), or -1 on failure. */
int32_t leptris_wasm_plan_spec_add_plan(uint32_t spec_id,
                                        const char* element_name,
                                        int ns_form, const char* ns_uri,
                                        const char* ns_prefix, int flags) {
    LwSpec* s = lw_spec_at(spec_id);
    if (!s || !element_name) return -1;
    if (s->plan_count == s->plan_cap) {
        int next = s->plan_cap ? s->plan_cap * 2 : 4;
        LwSpecPlan* grown =
            (LwSpecPlan*)realloc(s->plans, (size_t)next * sizeof(*s->plans));
        if (!grown) return -1;
        s->plans = grown;
        s->plan_cap = next;
    }
    LwSpecPlan* p = &s->plans[s->plan_count];
    memset(p, 0, sizeof(*p));
    p->element_name = lw_strdup(element_name);
    p->ns_form = ns_form;
    p->ns_uri = ns_uri ? lw_strdup(ns_uri) : NULL;
    p->ns_prefix = ns_prefix ? lw_strdup(ns_prefix) : NULL;
    p->flags = flags;
    s->plan_count++;
    return p->element_name ? (int32_t)s->plan_count - 1 : -1;
}

/* Append an attribute row; returns its 0-based row index, or -1. */
int32_t leptris_wasm_plan_spec_add_attr(uint32_t spec_id, int plan_index,
                                        const char* wire_name, int kind,
                                        int type_tag, int ns_form,
                                        const char* ns_uri,
                                        const char* ns_prefix) {
    LwSpec* s = lw_spec_at(spec_id);
    if (!s || !wire_name || plan_index < 0 || plan_index >= s->plan_count)
        return -1;
    LwPlanRow* row =
        lw_spec_row_append(&s->plans[plan_index].attrs,
                           &s->plans[plan_index].attr_count,
                           &s->plans[plan_index].attr_cap);
    if (!row) return -1;
    row->wire_name = lw_strdup(wire_name);
    row->kind = kind;
    row->type_tag = type_tag;
    row->ns_form = ns_form;
    row->ns_uri = ns_uri ? lw_strdup(ns_uri) : NULL;
    row->ns_prefix = ns_prefix ? lw_strdup(ns_prefix) : NULL;
    return row->wire_name ? (int32_t)s->plans[plan_index].attr_count - 1 : -1;
}

/* Append a child row; returns its 0-based row index, or -1. */
int32_t leptris_wasm_plan_spec_add_child(uint32_t spec_id, int plan_index,
                                         const char* wire_name, int kind,
                                         int type_tag, int child_plan_index,
                                         int ns_form, int pad0,
                                         const char* ns_uri,
                                         const char* ns_prefix) {
    LwSpec* s = lw_spec_at(spec_id);
    if (!s || !wire_name || plan_index < 0 || plan_index >= s->plan_count)
        return -1;
    LwPlanRow* row =
        lw_spec_row_append(&s->plans[plan_index].children,
                           &s->plans[plan_index].child_count,
                           &s->plans[plan_index].child_cap);
    if (!row) return -1;
    row->wire_name = lw_strdup(wire_name);
    row->kind = kind;
    row->type_tag = type_tag;
    row->child_plan_index = child_plan_index;
    row->ns_form = ns_form;
    row->pad0 = pad0;
    row->ns_uri = ns_uri ? lw_strdup(ns_uri) : NULL;
    row->ns_prefix = ns_prefix ? lw_strdup(ns_prefix) : NULL;
    return row->wire_name ? (int32_t)s->plans[plan_index].child_count - 1
                          : -1;
}

/* Attach a #1272 predicate row (AND across pairs) to an attribute
 * (is_attr = 1) or child (0) row. Returns the predicate index, or
 * -1 on a stale spec/row or allocation failure. */
int32_t leptris_wasm_plan_spec_add_predicate(uint32_t spec_id,
                                             int plan_index, int is_attr,
                                             int row_index, const char* name,
                                             const char* expected) {
    LwSpec* s = lw_spec_at(spec_id);
    if (!s || !name || !expected || plan_index < 0 ||
        plan_index >= s->plan_count || row_index < 0)
        return -1;
    LwSpecPlan* p = &s->plans[plan_index];
    if ((is_attr && row_index >= p->attr_count) ||
        (!is_attr && row_index >= p->child_count))
        return -1;
    LwPlanRow* row =
        is_attr ? &p->attrs[row_index] : &p->children[row_index];
    if (row->pred_count == row->pred_cap) {
        int next = row->pred_cap ? row->pred_cap * 2 : 2;
        LwPred* grown =
            (LwPred*)realloc(row->preds, (size_t)next * sizeof(*row->preds));
        if (!grown) return -1;
        row->preds = grown;
        row->pred_cap = next;
    }
    LwPred* pred = &row->preds[row->pred_count];
    pred->wire_name = lw_strdup(name);
    pred->expected_value = lw_strdup(expected);
    row->pred_count++;
    return pred->wire_name && pred->expected_value
               ? row->pred_count - 1
               : -1;
}

void leptris_wasm_plan_spec_free(uint32_t spec_id) {
    if (spec_id < 1 || spec_id > LW_MAX_PLANS) return;
    LwSpec* s = lw_specs[spec_id - 1];
    lw_free_spec(s);
    lw_specs[spec_id - 1] = NULL;
}

/* Track a POD array so a mid-build failure frees them all; grows
 * the tracking list on demand. Returns 0 on allocation failure. */
static int lw_junk_push(void*** junk, size_t* n, size_t* cap, void* p) {
    if (*n == *cap) {
        size_t next = *cap ? *cap * 2 : 16;
        void** grown = (void**)realloc(*junk, next * sizeof(**junk));
        if (!grown) return 0;
        *junk = grown;
        *cap = next;
    }
    (*junk)[(*n)++] = p;
    return 1;
}

/* Compile the spec into the plan registry and CONSUME the spec slot
 * (success and failure alike — the builder protocol is one-shot).
 * Returns the plan registry id, or 0 on failure (last_error says
 * why; the engine's status channel folds bad specs into NULL). */
uint32_t leptris_wasm_plan_build(uint32_t spec_id) {
    LwSpec* s = lw_spec_at(spec_id);
    uint32_t result = 0;
    leptris_element_plan* engine_plans = NULL;
    void** junk = NULL;
    size_t junk_n = 0;
    size_t junk_cap = 0;
    int ok = s && s->plan_count > 0;
    if (ok) {
        engine_plans = (leptris_element_plan*)calloc(
            (size_t)s->plan_count, sizeof(*engine_plans));
        ok = engine_plans != NULL;
    }
    /* Track every POD array so a mid-build failure frees them all. */
    for (int i = 0; ok && i < s->plan_count; i++) {
        LwSpecPlan* sp = &s->plans[i];
        leptris_element_plan* ep = &engine_plans[i];
        ep->element_name = sp->element_name;
        ep->ns_form = (uint8_t)sp->ns_form;
        ep->ns_uri = sp->ns_uri;
        ep->ns_prefix = sp->ns_prefix;
        ep->flags = (uint16_t)sp->flags;
        if (sp->attr_count) {
            leptris_attr_plan* attrs = (leptris_attr_plan*)calloc(
                (size_t)sp->attr_count, sizeof(*attrs));
            if (!attrs) { ok = 0; break; }
            if (!lw_junk_push(&junk, &junk_n, &junk_cap, attrs)) {
                ok = 0;
                break;
            }
            for (int j = 0; ok && j < sp->attr_count; j++) {
                LwPlanRow* r = &sp->attrs[j];
                attrs[j].wire_name = r->wire_name;
                attrs[j].kind = (uint8_t)r->kind;
                attrs[j].type_tag = (uint8_t)r->type_tag;
                attrs[j].ns_form = (uint8_t)r->ns_form;
                attrs[j].ns_uri = r->ns_uri;
                attrs[j].ns_prefix = r->ns_prefix;
                if (!r->pred_count) continue;
                leptris_attr_predicate* ps =
                    (leptris_attr_predicate*)calloc(
                        (size_t)r->pred_count, sizeof(*ps));
                if (!ps) { ok = 0; break; }
                if (!lw_junk_push(&junk, &junk_n, &junk_cap, ps)) {
                    ok = 0;
                    break;
                }
                for (int k = 0; k < r->pred_count; k++) {
                    ps[k].wire_name = r->preds[k].wire_name;
                    ps[k].expected_value = r->preds[k].expected_value;
                }
                attrs[j].predicate_count = (uint16_t)r->pred_count;
                attrs[j].predicates = ps;
            }
            ep->attribute_count = (uint32_t)sp->attr_count;
            ep->attribute_plans = attrs;
        }
        if (sp->child_count) {
            leptris_child_plan* kids = (leptris_child_plan*)calloc(
                (size_t)sp->child_count, sizeof(*kids));
            if (!kids) { ok = 0; break; }
            if (!lw_junk_push(&junk, &junk_n, &junk_cap, kids)) {
                ok = 0;
                break;
            }
            for (int j = 0; ok && j < sp->child_count; j++) {
                LwPlanRow* r = &sp->children[j];
                kids[j].wire_name = r->wire_name;
                kids[j].kind = (uint8_t)r->kind;
                kids[j].type_tag = (uint8_t)r->type_tag;
                kids[j].child_plan_index = r->child_plan_index;
                kids[j].ns_form = (uint8_t)r->ns_form;
                kids[j].pad0 = (uint8_t)r->pad0;
                kids[j].ns_uri = r->ns_uri;
                kids[j].ns_prefix = r->ns_prefix;
                if (!r->pred_count) continue;
                leptris_attr_predicate* ps =
                    (leptris_attr_predicate*)calloc(
                        (size_t)r->pred_count, sizeof(*ps));
                if (!ps) { ok = 0; break; }
                if (!lw_junk_push(&junk, &junk_n, &junk_cap, ps)) {
                    ok = 0;
                    break;
                }
                for (int k = 0; k < r->pred_count; k++) {
                    ps[k].wire_name = r->preds[k].wire_name;
                    ps[k].expected_value = r->preds[k].expected_value;
                }
                kids[j].predicate_count = (uint16_t)r->pred_count;
                kids[j].predicates = ps;
            }
            ep->child_count = (uint32_t)sp->child_count;
            ep->child_plans = kids;
        }
    }
    if (ok) {
        leptris_plan_spec spec;
        spec.abi_version = leptris_plan_abi_version();
        spec.plan_count = (uint32_t)s->plan_count;
        spec.plans = engine_plans;
        LeptrisStatus st = LEPTRIS_OK;
        LeptrisPlan plan = leptris_plan_build(&spec, &st);
        if (plan) {
            for (int i = 0; i < LW_MAX_PLANS; i++) {
                if (lw_plans[i]) continue;
                lw_plans[i] = plan;
                result = (uint32_t)(i + 1);
                break;
            }
            if (!result) leptris_plan_free(plan); /* registry full */
        }
    }
    for (size_t i = 0; i < junk_n; i++) free(junk[i]);
    free(junk);
    free(engine_plans);
    lw_free_spec(s);
    if (spec_id >= 1 && spec_id <= LW_MAX_PLANS) lw_specs[spec_id - 1] = NULL;
    return result;
}

void leptris_wasm_plan_close(uint32_t id) {
    if (id < 1 || id > LW_MAX_PLANS) return;
    if (lw_plans[id - 1]) {
        leptris_plan_free(lw_plans[id - 1]);
        lw_plans[id - 1] = NULL;
    }
}

/* ---- plan result JSON ----------------------------------------------
 * The whole-subtree result serializes to JSON in one crossing (the
 * xpath_full/xsd_error_report pattern) and is freed inside the call
 * — no engine handles cross the boundary. The wire shape mirrors
 * the ruby PlanValue#to_ruby tree:
 *   ELEMENT    -> {"kind":"element","name":W|null,"type_tag":N,
 *                  "attributes":{wire:value,...},"children":[...]}
 *   COLLECTION -> {"kind":"collection","name":W,"type_tag":N,
 *                  "items":[...]}   (the host folds this into a
 *                  bare array after plan threading)
 *   SCALAR/RAW -> the typed value: number for tag 1/2 (int/float,
 *                  numbers beyond JS's exact-integer range fall back
 *                  to the string), true/false for tag 3, string
 *                  otherwise — the engine's #1269a in-pass types
 *                  with ruby's lenient string fallback
 *   CALLBACK   -> {"value":S,"position":N,"type_tag":N}
 * Traversal is iterative (an explicit frame stack) so deep
 * documents cannot exhaust the wasm call stack — the lw_tree
 * discipline. */

typedef struct {
    LeptrisPlanResult value; /* borrowed */
    size_t next;
} LwPlanFrame;

/* Typed scalar/RAW value emission (ruby typed_string_value). */
static int lw_plan_emit_typed(LwJson* out, LeptrisPlanResult v) {
    const char* s = leptris_plan_value_string(v);
    int tag = (int)leptris_plan_value_type_tag(v);
    if (tag == 1) {
        int64_t i;
        if (leptris_plan_value_int(v, &i) == 0 &&
            i >= -(int64_t)9007199254740992LL &&
            i <= (int64_t)9007199254740992LL) {
            char buf[32];
            int n = snprintf(buf, sizeof buf, "%lld", (long long)i);
            return n > 0 && lw_json_bytes(out, buf, (size_t)n);
        }
    } else if (tag == 2) {
        double d;
        if (leptris_plan_value_float(v, &d) == 0 && d == d)
            return lw_json_number(out, d);
    } else if (tag == 3) {
        int b;
        if (leptris_plan_value_bool(v, &b) == 0) {
            /* Two direct literals: sizeof on a char* ternary decays
             * to pointer size, not the string length. */
            if (b) return LW_JSON(out, "true");
            return LW_JSON(out, "false");
        }
        /* ruby's lenient bool fallback */
        if (s && (!strcmp(s, "true") || !strcmp(s, "1")))
            return LW_JSON(out, "true");
        if (s && (!strcmp(s, "false") || !strcmp(s, "0")))
            return LW_JSON(out, "false");
    }
    return lw_json_string(out, s ? s : "");
}

/* CALLBACK row: raw value + byte position + tag echo. */
static int lw_plan_emit_callback(LwJson* out, LeptrisPlanResult v) {
    return LW_JSON(out, "{\"value\":") &&
           lw_json_string(out, leptris_plan_value_string(v)) &&
           LW_JSON(out, ",\"position\":") &&
           lw_json_number(out,
               (double)leptris_plan_value_position(v)) &&
           LW_JSON(out, ",\"type_tag\":") &&
           lw_json_number(out,
               (double)leptris_plan_value_type_tag(v)) &&
           LW_JSON(out, "}");
}

/* All bound attributes in one crossing (#1670), plan-row order —
 * the same set and order ruby's collected_attributes walks. */
static int lw_plan_emit_attributes(LwJson* out, LeptrisPlanResult v) {
    size_t n = leptris_plan_value_attribute_count(v);
    if (!n) return LW_JSON(out, "{}");
    size_t cap = leptris_plan_value_attributes_snapshot(
        v, NULL, 0, NULL, NULL, 0, NULL);
    if (!cap) return LW_JSON(out, "{}");
    char* names = (char*)malloc(cap);
    char* values = (char*)malloc(cap);
    size_t* name_offsets =
        (size_t*)malloc((n + 1) * sizeof(*name_offsets));
    size_t* value_offsets =
        (size_t*)malloc((n + 1) * sizeof(*value_offsets));
    int ok = names && values && name_offsets && value_offsets;
    while (ok) {
        size_t rc = leptris_plan_value_attributes_snapshot(
            v, names, cap, name_offsets, values, cap, value_offsets);
        if (rc == 0) break;
        if (rc == (size_t)-1) {
            cap *= 2;
            char* names2 = (char*)realloc(names, cap);
            char* values2 = (char*)realloc(values, cap);
            if (!names2 || !values2) { ok = 0; break; }
            names = names2;
            values = values2;
            continue;
        }
        ok = 0;
        break;
    }
    if (ok) ok = LW_JSON(out, "{");
    for (size_t i = 0; ok && i < n; i++) {
        ok = (i ? LW_JSON(out, ",") : 1) &&
             lw_json_string(out, names + name_offsets[i]) &&
             LW_JSON(out, ":") &&
             lw_json_string(out, values + value_offsets[i]);
    }
    if (ok) ok = LW_JSON(out, "}");
    free(names);
    free(values);
    free(name_offsets);
    free(value_offsets);
    return ok;
}

/* Emit one value's opening. Returns 1 = leaf fully emitted,
 * 2 = container (children/items array left open), 0 = failure. */
static int lw_plan_emit_open(LwJson* out, LeptrisPlanResult v) {
    switch (leptris_plan_value_kind(v)) {
    case LEPTRIS_PLAN_VALUE_ELEMENT:
        return LW_JSON(out, "{\"kind\":\"element\",\"name\":") &&
               lw_json_nullable_string(out, leptris_plan_value_name(v)) &&
               LW_JSON(out, ",\"type_tag\":") &&
               lw_json_number(out,
                   (double)leptris_plan_value_type_tag(v)) &&
               LW_JSON(out, ",\"attributes\":") &&
               lw_plan_emit_attributes(out, v) &&
               LW_JSON(out, ",\"children\":[")
                   ? 2
                   : 0;
    case LEPTRIS_PLAN_VALUE_COLLECTION:
        return LW_JSON(out, "{\"kind\":\"collection\",\"name\":") &&
               lw_json_nullable_string(out, leptris_plan_value_name(v)) &&
               LW_JSON(out, ",\"type_tag\":") &&
               lw_json_number(out,
                   (double)leptris_plan_value_type_tag(v)) &&
               LW_JSON(out, ",\"items\":[")
                   ? 2
                   : 0;
    case LEPTRIS_PLAN_VALUE_CALLBACK:
        return lw_plan_emit_callback(out, v) ? 1 : 0;
    default:
        return lw_plan_emit_typed(out, v) ? 1 : 0;
    }
}

static char* lw_plan_result_json(LeptrisPlanResult root) {
    LwJson out = {NULL, 0, 0};
    LwPlanFrame* stack = NULL;
    size_t depth = 0;
    size_t capacity = 0;
    LeptrisPlanResult current = root;
    int ok = root != NULL;
    while (ok) {
        int state = lw_plan_emit_open(&out, current);
        if (state == 0) { ok = 0; break; }
        if (state == 2) {
            if (depth == capacity) {
                size_t next = capacity ? capacity * 2 : 16;
                if (next > SIZE_MAX / sizeof(*stack)) { ok = 0; break; }
                LwPlanFrame* frames = (LwPlanFrame*)realloc(
                    stack, next * sizeof(*stack));
                if (!frames) { ok = 0; break; }
                stack = frames;
                capacity = next;
            }
            stack[depth].value = current;
            stack[depth].next = 0;
            depth++;
        }
        /* Close every container whose children are exhausted; empty
         * containers close immediately. */
        while (depth) {
            LwPlanFrame* f = &stack[depth - 1];
            if (f->next < leptris_plan_value_count(f->value)) break;
            if (!LW_JSON(&out, "]}")) { ok = 0; break; }
            depth--;
        }
        if (!ok || !depth) break;
        LwPlanFrame* f = &stack[depth - 1];
        if (f->next && !LW_JSON(&out, ",")) { ok = 0; break; }
        LeptrisPlanResult child = leptris_plan_value_at(f->value, f->next);
        f->next++;
        if (!child) { ok = 0; break; }
        current = child;
    }
    free(stack);
    if (!ok) {
        free(out.data);
        return NULL;
    }
    return out.data;
}

/* Walk a registered document (ctx = element address as in the write
 * face, 0 = the document root) against a registered plan. NULL on
 * a stale id, walk failure, or allocation failure. */
char* leptris_wasm_plan_walk(int doc_id, uint32_t ctx, uint32_t plan_id) {
    LeptrisDocument doc = lw_doc_at(doc_id);
    LeptrisPlan plan = lw_plan_at(plan_id);
    if (!doc || !plan) return NULL;
    LeptrisElement root = ctx ? (LeptrisElement)(uintptr_t)ctx
                              : leptris_document_root(doc);
    if (!root) return NULL;
    LeptrisStatus st = LEPTRIS_OK;
    LeptrisPlanResult r = leptris_plan_walk(doc, root, plan, &st);
    if (!r) return NULL;
    char* json = lw_plan_result_json(r);
    leptris_plan_result_free(r);
    return json;
}

/* Fused parse + walk + free (#1269b): source bytes -> the same
 * result JSON as plan_walk, no document registry slot needed. */
char* leptris_wasm_plan_materialize(const char* source, size_t len,
                                    uint32_t plan_id) {
    LeptrisPlan plan = lw_plan_at(plan_id);
    if (!plan || !source || !len) return NULL;
    LeptrisStatus st = LEPTRIS_OK;
    LeptrisPlanResult r = leptris_plan_materialize(source, len, plan, &st);
    if (!r) return NULL;
    char* json = lw_plan_result_json(r);
    leptris_plan_result_free(r);
    return json;
}

/* ---- XSLT face (leptris-ts#147) -------------------------------------
 * Compiled stylesheets live in their own registry addressed by 1-based
 * ids (16 live stylesheets), mirroring the schema registries; the
 * source documents are documents already registered by
 * leptris_wasm_load. The engine reads the XSLT version off the
 * stylesheet root's @version, so ONE compile/apply pair serves the
 * 1.0 and the 3.0 engine — xsl:iterate, xsl:map, accumulators and
 * the other 3.0 constructs ride leptris_xslt_parse just like 1.0
 * templates. */

#define LW_MAX_XSLT 16

static LeptrisXslt lw_xslt[LW_MAX_XSLT];

static LeptrisXslt lw_xslt_at(int id) {
    if (id < 1 || id > LW_MAX_XSLT) return NULL;
    return lw_xslt[id - 1];
}

/* Compile stylesheet text. 0 = malformed stylesheet (the engine's
 * diagnostic rides leptris_wasm_last_error) or a full registry. */
int leptris_wasm_xslt_compile(const char* text, size_t len) {
    if (!text || !len) return 0;
    int id = 0;
    for (int i = 0; i < LW_MAX_XSLT; i++)
        if (!lw_xslt[i]) { id = i + 1; break; }
    if (!id) return 0;
    LeptrisXslt x = leptris_xslt_parse(text, len);
    if (!x) return 0;
    lw_xslt[id - 1] = x;
    return id;
}

void leptris_wasm_xslt_close(int id) {
    if (id < 1 || id > LW_MAX_XSLT) return;
    if (lw_xslt[id - 1]) {
        leptris_xslt_free(lw_xslt[id - 1]);
        lw_xslt[id - 1] = NULL;
    }
}

/* Transform a registered document and hand back the SERIALIZED result
 * (top-level text nodes and result fragments preserved — the engine's
 * apply_string contract). The engine string is copied out so the host
 * frees with free_str. NULL = stale stylesheet/document id or a
 * transform failure (leptris_wasm_last_error says why). */
char* leptris_wasm_xslt_apply(int id, int doc_id) {
    LeptrisXslt x = lw_xslt_at(id);
    LeptrisDocument doc = lw_doc_at(doc_id);
    if (!x || !doc) return NULL;
    char* out = leptris_xslt_apply_string(x, doc);
    if (!out) return NULL;
    char* copy = lw_strdup(out);
    leptris_free_string(out);
    return copy;
}

/* ---- XQuery face (leptris-ts#147) -----------------------------------
 * Compiled XQuery 1.0 queries live in their own registry addressed by
 * 1-based ids (16 live queries), mirroring the schema registries. The
 * engine reuses the XPath result type for query results, so the full
 * face emits the same JSON shape as leptris_wasm_xpath_full and the
 * string face the same string value as leptris_wasm_xpath. */

#define LW_MAX_XQUERY 16

static LeptrisXQuery lw_xquery[LW_MAX_XQUERY];

static LeptrisXQuery lw_xquery_at(int id) {
    if (id < 1 || id > LW_MAX_XQUERY) return NULL;
    return lw_xquery[id - 1];
}

/* Compile a query (prolog + body). 0 = syntax error (the diagnostic
 * rides leptris_wasm_last_error) or a full registry. */
int leptris_wasm_xquery_compile(const char* text, size_t len) {
    if (!text || !len) return 0;
    int id = 0;
    for (int i = 0; i < LW_MAX_XQUERY; i++)
        if (!lw_xquery[i]) { id = i + 1; break; }
    if (!id) return 0;
    LeptrisXQuery q = leptris_xquery_parse(text, len);
    if (!q) return 0;
    lw_xquery[id - 1] = q;
    return id;
}

void leptris_wasm_xquery_close(int id) {
    if (id < 1 || id > LW_MAX_XQUERY) return;
    if (lw_xquery[id - 1]) {
        leptris_xquery_free(lw_xquery[id - 1]);
        lw_xquery[id - 1] = NULL;
    }
}

/* Evaluate against a registered document (document root as the
 * context item). NULL = stale query/document id, evaluation failure
 * (leptris_wasm_last_error says why), or allocation failure. */
char* leptris_wasm_xquery_eval(int id, int doc_id) {
    LeptrisXQuery q = lw_xquery_at(id);
    LeptrisDocument doc = lw_doc_at(doc_id);
    if (!q || !doc) return NULL;
    LeptrisXPathResult r = leptris_xquery_eval(q, doc, NULL);
    if (!r) return NULL;
    char* json = lw_xpath_result_json(r);
    leptris_xpath_result_free(r);
    return json;
}

/* The string-value form (leptris_wasm_xpath parity): nodesets yield
 * the first item's string value, atomics their string form. NULL =
 * stale ids, evaluation failure, or no string form. */
char* leptris_wasm_xquery_eval_string(int id, int doc_id) {
    LeptrisXQuery q = lw_xquery_at(id);
    LeptrisDocument doc = lw_doc_at(doc_id);
    if (!q || !doc) return NULL;
    LeptrisXPathResult r = leptris_xquery_eval(q, doc, NULL);
    if (!r) return NULL;
    char* s = leptris_xpath_result_string(r);
    leptris_xpath_result_free(r);
    return s;
}

/* ---- streaming face (leptris-ts#147): the StAX pull cursor ---------
 * Pull parsers live in their own registry addressed by 1-based ids
 * (16 live pullers), mirroring the schema registries. leptris_pull_new
 * BORROWS its input bytes, so the bridge keeps its own copy alive for
 * the puller's lifetime (freed at pull_close, after the puller).
 *
 * Events cross as JSON objects — {type, name?, text?, attrs?}, the
 * ruby Pull::Event vocabulary (start_element | end_element | text |
 * comment | cdata | pi | end_document | error | start_prefix |
 * end_prefix); absent fields are omitted rather than nulled, and
 * `attrs` rides only a start_element that carries attributes. Two
 * deliveries: pull_next stages ONE event, pull_drain emits up to
 * max_count events in a single crossing (the recorder bulk-drain shape
 * hosts use to dodge per-event marshalling). */

#define LW_MAX_PULLS 16

typedef struct {
    LeptrisPullParser pull;
    char* input; /* owned copy; the puller borrows these bytes */
} LwPull;

static LwPull lw_pulls[LW_MAX_PULLS];

static LwPull* lw_pull_at(int id) {
    if (id < 1 || id > LW_MAX_PULLS) return NULL;
    return lw_pulls[id - 1].pull ? &lw_pulls[id - 1] : NULL;
}

static const char* lw_pull_type_name(int type) {
    switch (type) {
    case LEPTRIS_PULL_START_ELEMENT: return "start_element";
    case LEPTRIS_PULL_END_ELEMENT: return "end_element";
    case LEPTRIS_PULL_TEXT: return "text";
    case LEPTRIS_PULL_COMMENT: return "comment";
    case LEPTRIS_PULL_CDATA: return "cdata";
    case LEPTRIS_PULL_PI: return "pi";
    case LEPTRIS_PULL_END_DOCUMENT: return "end_document";
    case LEPTRIS_PULL_ERROR: return "error";
    case LEPTRIS_PULL_START_PREFIX: return "start_prefix";
    case LEPTRIS_PULL_END_PREFIX: return "end_prefix";
    default: return "unknown";
    }
}

/* One event as a JSON object body. Attribute accessors serve only the
 * event leptris_pull_next just returned, so the attrs object is read
 * here — never by the host, one crossing later. */
static int lw_pull_event_json(LwJson* out, LeptrisPullParser pull,
                              const LeptrisPullEvent* ev) {
    int ok = LW_JSON(out, "{\"type\":") &&
             lw_json_string(out, lw_pull_type_name((int)ev->type));
    if (ok && ev->name)
        ok = LW_JSON(out, ",\"name\":\"") &&
             lw_json_string_body_n(out, ev->name, strlen(ev->name)) &&
             LW_JSON(out, "\"");
    if (ok && ev->text)
        ok = LW_JSON(out, ",\"text\":\"") &&
             lw_json_string_body_n(out, ev->text, ev->text_len) &&
             LW_JSON(out, "\"");
    if (ok && ev->type == LEPTRIS_PULL_START_ELEMENT) {
        size_t n = leptris_pull_attr_count(pull);
        if (n) {
            ok = LW_JSON(out, ",\"attrs\":{");
            for (size_t i = 0; ok && i < n; i++) {
                const char* name = leptris_pull_attr_name(pull, i);
                const char* value = leptris_pull_attr_value(pull, i);
                ok = (i ? LW_JSON(out, ",") : 1) &&
                     lw_json_string(out, name ? name : "") &&
                     LW_JSON(out, ":") &&
                     lw_json_string(out, value ? value : "");
            }
            if (ok) ok = LW_JSON(out, "}");
        }
    }
    return ok && LW_JSON(out, "}");
}

/* 0 = the puller could not be created (empty input, OOM) or the
 * registry is full. */
int leptris_wasm_pull_open(const char* xml, size_t len) {
    if (!xml || !len) return 0;
    int id = 0;
    for (int i = 0; i < LW_MAX_PULLS; i++)
        if (!lw_pulls[i].pull) { id = i + 1; break; }
    if (!id) return 0;
    char* input = (char*)malloc(len + 1);
    if (!input) return 0;
    memcpy(input, xml, len);
    input[len] = '\0';
    LeptrisPullParser pull = leptris_pull_new(input, len);
    if (!pull) {
        free(input);
        return 0;
    }
    lw_pulls[id - 1].pull = pull;
    lw_pulls[id - 1].input = input;
    return id;
}

/* The next event as a JSON object. A malloc'd EMPTY string means the
 * stream is exhausted; NULL means a stale pull id or allocation
 * failure. The engine's final events are end_document on success and
 * {type:"error", text:message} on a malformed document. */
char* leptris_wasm_pull_next(int id) {
    LwPull* slot = lw_pull_at(id);
    if (!slot) return NULL;
    const LeptrisPullEvent* ev = leptris_pull_next(slot->pull);
    if (!ev) return lw_strdup("");
    LwJson out = {NULL, 0, 0};
    if (!lw_pull_event_json(&out, slot->pull, ev)) {
        free(out.data);
        return NULL;
    }
    return out.data;
}

/* Drain up to max_count events (0 = the rest of the stream) as ONE
 * JSON array — a single crossing per batch. NULL = stale pull id or
 * allocation failure. */
char* leptris_wasm_pull_drain(int id, size_t max_count) {
    LwPull* slot = lw_pull_at(id);
    if (!slot) return NULL;
    LwJson out = {NULL, 0, 0};
    int ok = LW_JSON(&out, "[");
    size_t emitted = 0;
    while (ok && (!max_count || emitted < max_count)) {
        const LeptrisPullEvent* ev = leptris_pull_next(slot->pull);
        if (!ev) break;
        if (emitted && !LW_JSON(&out, ",")) { ok = 0; break; }
        if (!lw_pull_event_json(&out, slot->pull, ev)) { ok = 0; break; }
        emitted++;
    }
    if (!ok || !LW_JSON(&out, "]")) {
        free(out.data);
        return NULL;
    }
    return out.data;
}

void leptris_wasm_pull_close(int id) {
    if (id < 1 || id > LW_MAX_PULLS) return;
    /* The puller first: its one-shot event strings borrow the input. */
    if (lw_pulls[id - 1].pull) {
        leptris_pull_free(lw_pulls[id - 1].pull);
        lw_pulls[id - 1].pull = NULL;
    }
    free(lw_pulls[id - 1].input);
    lw_pulls[id - 1].input = NULL;
}

