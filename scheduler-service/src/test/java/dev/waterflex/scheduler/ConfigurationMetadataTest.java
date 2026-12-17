package dev.waterflex.scheduler;

import java.io.IOException;
import java.io.InputStream;
import java.lang.reflect.Constructor;
import java.lang.reflect.Executable;
import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.lang.reflect.Parameter;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Properties;
import java.util.Set;
import java.util.TreeMap;
import java.util.TreeSet;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.AnnotatedBeanDefinition;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.beans.factory.config.BeanDefinition;
import org.springframework.context.annotation.ClassPathScanningCandidateComponentProvider;
import org.springframework.core.annotation.AnnotationUtils;
import org.springframework.scheduling.annotation.Scheduled;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * The service reads its own settings with {@code @Value}, which gives the IDE's Spring tools no description of them, so
 * they flag every such key in application.properties as unknown. META-INF/additional-spring-configuration-metadata.json
 * describes them by hand; this keeps that file in step with the code. Every key a class on the classpath reads (its
 * {@code @Value} placeholders and {@code @Scheduled} timings, the calculation engine's included) has an entry with the
 * same type and default, every entry is still read, and every custom key application.properties sets is described.
 * A key with no default, or an empty one that means "unset", has no defaultValue: the metadata never invents one.
 */
class ConfigurationMetadataTest {
    private static final String METADATA = "/META-INF/additional-spring-configuration-metadata.json";
    private static final Pattern PLACEHOLDER = Required.value(Pattern.compile("\\$\\{([^:}]+)(?::([^}]*))?}"));
    /** Boot describes its own keys. */
    private static final List<String> BOOT_PREFIXES = Required.value(List.of("spring.", "server.", "management.", "logging."));

    /** A key the code reads; the type is null where the annotation names none ({@code @Scheduled}). */
    record Read(String key, @Nullable String defaultValue, @Nullable String type, String source) { }

    record Entry(String name, String type, @Nullable String defaultValue) { }

    @Test void metadataDescribesExactlyTheKeysTheCodeReads() throws IOException {
        List<String> problems = problems(codeReads(), metadata(load()), propertiesKeys());
        assertTrue(problems.isEmpty(), "Configuration metadata is out of step with the code:\n" + String.join("\n", problems));
    }

    @Test void aKeyMissingFromTheMetadataIsReported() throws IOException {
        Map<String, Entry> metadata = new TreeMap<>(metadata(load()));
        assertTrue(metadata.remove("scheduler.retention.days") != null, "the fixture key must be described");
        List<String> problems = problems(codeReads(), metadata, propertiesKeys());
        assertTrue(problems.stream().anyMatch(problem -> problem.startsWith("scheduler.retention.days is read by")), String.join("\n", problems));
        assertTrue(problems.stream().anyMatch(problem -> problem.startsWith("scheduler.retention.days is set in application.properties")), String.join("\n", problems));
    }

    @Test void aDefaultOrTypeThatDiffersFromTheCodeIsReported() throws IOException {
        Map<String, Entry> metadata = new TreeMap<>(metadata(load()));
        metadata.put("routing.cache.max-entries", new Entry("routing.cache.max-entries", "java.lang.Integer", "1"));
        metadata.put("scheduler.study.receipts", new Entry("scheduler.study.receipts", "java.lang.String", "false"));
        List<String> problems = problems(codeReads(), metadata, propertiesKeys());
        assertTrue(problems.contains("routing.cache.max-entries: metadata defaultValue 1, code default 100000"), String.join("\n", problems));
        assertTrue(problems.contains("scheduler.study.receipts: metadata type java.lang.String, code type java.lang.Boolean"), String.join("\n", problems));
    }

    @Test void anEntryNoCodeReadsIsReported() throws IOException {
        Map<String, Entry> metadata = new TreeMap<>(metadata(load()));
        metadata.put("scheduler.retired", new Entry("scheduler.retired", "java.lang.String", null));
        assertTrue(problems(codeReads(), metadata, propertiesKeys()).contains("scheduler.retired has a metadata entry but no code reads it"));
    }

    @Test void aMalformedEntryIsRefusedByName() {
        AssertionError missing = assertThrows(AssertionError.class, () -> metadata(parse(
                "{\"properties\":[{\"name\":\"scheduler.role\",\"type\":\"java.lang.String\"}]}")));
        assertTrue(Required.value(missing.getMessage()).contains("scheduler.role"), missing.getMessage());
        AssertionError empty = assertThrows(AssertionError.class, () -> metadata(parse(
                "{\"properties\":[{\"name\":\"routing.url\",\"type\":\"java.lang.String\",\"description\":\"d\",\"defaultValue\":\"\"}]}")));
        assertTrue(Required.value(empty.getMessage()).contains("routing.url"), empty.getMessage());
        assertThrows(AssertionError.class, () -> metadata(parse("{\"properties\":{}}")));
    }

    @Test void placeholdersParseKeyAndDefault() {
        List<Read> reads = new ArrayList<>();
        placeholders("${a.b:1} and ${c.d} and ${e.f:}", "java.lang.String", "test", reads);
        assertEquals(List.of(new Read("a.b", "1", "java.lang.String", "test"), new Read("c.d", null, "java.lang.String", "test"),
                new Read("e.f", null, "java.lang.String", "test")), reads);
    }

    static List<String> problems(Map<String, List<Read>> code, Map<String, Entry> metadata, Set<String> propertiesKeys) {
        List<String> problems = new ArrayList<>();
        code.forEach((key, reads) -> {
            Set<@Nullable String> defaults = new java.util.HashSet<>();
            Set<String> types = new TreeSet<>();
            Set<String> sources = new TreeSet<>();
            for (Read read : reads) {
                defaults.add(read.defaultValue());
                String type = read.type();
                if (type != null) types.add(type);
                sources.add(read.source());
            }
            if (defaults.size() > 1) problems.add(key + " is read with different defaults by " + sources);
            if (types.size() > 1) problems.add(key + " is read as different types " + types + " by " + sources);
            Entry entry = metadata.get(key);
            if (entry == null) { problems.add(key + " is read by " + sources + " but has no metadata entry"); return; }
            @Nullable String codeDefault = reads.get(0).defaultValue();
            if (defaults.size() == 1 && !java.util.Objects.equals(entry.defaultValue(), codeDefault))
                problems.add(key + ": metadata defaultValue " + entry.defaultValue() + ", code default " + codeDefault);
            if (types.size() == 1 && !types.contains(entry.type()))
                problems.add(key + ": metadata type " + entry.type() + ", code type " + types.iterator().next());
        });
        for (String name : metadata.keySet())
            if (!code.containsKey(name)) problems.add(name + " has a metadata entry but no code reads it");
        for (String key : propertiesKeys)
            if (!metadata.containsKey(key)) problems.add(key + " is set in application.properties but has no metadata entry");
        return problems;
    }

    /** Every custom key the classes on the test classpath read, outside the test classes themselves. */
    static Map<String, List<Read>> codeReads() {
        var scanner = new ClassPathScanningCandidateComponentProvider(false) {
            @Override protected boolean isCandidateComponent(AnnotatedBeanDefinition definition) {
                return definition.getMetadata().isIndependent();
            }
        };
        scanner.addIncludeFilter((_, _) -> true);
        List<Read> reads = new ArrayList<>();
        ClassLoader loader = Required.value(ConfigurationMetadataTest.class.getClassLoader());
        for (BeanDefinition candidate : scanner.findCandidateComponents("dev.waterflex")) {
            if (String.valueOf(candidate.getResourceDescription()).contains("test-classes")) continue;
            String name = Required.value(candidate.getBeanClassName());
            Class<?> type;
            try { type = Required.value(Class.forName(name, false, loader)); }
            catch (ClassNotFoundException missing) { throw new AssertionError("Cannot load scanned class " + name, missing); }
            read(type, reads);
        }
        Map<String, List<Read>> byKey = new TreeMap<>();
        for (Read read : reads) byKey.computeIfAbsent(read.key(), _ -> new ArrayList<>()).add(read);
        return byKey;
    }

    private static void read(Class<?> type, List<Read> reads) {
        List<Executable> executables = new ArrayList<>();
        for (Constructor<?> constructor : type.getDeclaredConstructors()) executables.add(constructor);
        for (Method method : type.getDeclaredMethods()) {
            executables.add(method);
            for (Scheduled scheduled : method.getAnnotationsByType(Scheduled.class)) {
                String source = type.getSimpleName() + "." + method.getName();
                placeholders(Required.value(scheduled.cron()), null, source, reads);
                placeholders(Required.value(scheduled.fixedDelayString()), null, source, reads);
                placeholders(Required.value(scheduled.fixedRateString()), null, source, reads);
                placeholders(Required.value(scheduled.initialDelayString()), null, source, reads);
            }
        }
        for (Executable executable : executables)
            for (Parameter parameter : executable.getParameters()) {
                @Nullable Value value = AnnotationUtils.getAnnotation(Required.value(parameter), Value.class);
                if (value != null) placeholders(Required.value(value.value()), typeName(Required.value(parameter.getType())), Required.value(type.getSimpleName()), reads);
            }
        for (Field field : type.getDeclaredFields()) {
            @Nullable Value value = AnnotationUtils.getAnnotation(Required.value(field), Value.class);
            if (value != null) placeholders(Required.value(value.value()), typeName(Required.value(field.getType())), Required.value(type.getSimpleName()), reads);
        }
    }

    static void placeholders(String expression, @Nullable String type, String source, List<Read> reads) {
        Matcher matcher = Required.value(PLACEHOLDER.matcher(expression));
        while (matcher.find()) {
            String key = Required.value(matcher.group(1)).strip();
            if (BOOT_PREFIXES.stream().anyMatch(key::startsWith)) continue;
            String fallback = matcher.group(2);
            reads.add(new Read(key, fallback == null || fallback.isEmpty() ? null : fallback, type, source));
        }
    }

    private static String typeName(Class<?> type) {
        if (type == int.class) return "java.lang.Integer";
        if (type == long.class) return "java.lang.Long";
        if (type == boolean.class) return "java.lang.Boolean";
        if (type == double.class) return "java.lang.Double";
        return Required.value(type.getName());
    }

    /** The metadata's properties by name, refusing an entry without a name, type or description, or with an empty default. */
    static Map<String, Entry> metadata(JsonNode root) {
        JsonNode properties = Required.value(root.path("properties"));
        if (!properties.isArray()) throw new AssertionError("The metadata has no properties array");
        Map<String, Entry> entries = new TreeMap<>();
        for (JsonNode listed : properties) {
            JsonNode property = Required.value(listed);
            String name = text(property, "name", Required.value(String.valueOf(property)));
            String type = text(property, "type", name);
            text(property, "description", name);
            JsonNode fallback = property.get("defaultValue");
            String defaultValue = null;
            if (fallback != null) {
                if (!fallback.isValueNode() || fallback.isNull()) throw new AssertionError(name + ": defaultValue must be a string, number or boolean");
                defaultValue = Required.value(fallback.asString());
                if (defaultValue.isEmpty()) throw new AssertionError(name + ": an empty defaultValue invents a value; leave it out");
            }
            if (entries.put(name, new Entry(name, type, defaultValue)) != null) throw new AssertionError(name + " is described twice");
        }
        for (JsonNode listed : Required.value(root.path("hints"))) {
            JsonNode hint = Required.value(listed);
            String name = text(hint, "name", Required.value(String.valueOf(hint)));
            if (!entries.containsKey(name)) throw new AssertionError("The hint " + name + " names no described property");
        }
        return entries;
    }

    private static String text(JsonNode node, String field, String entry) {
        JsonNode value = node.get(field);
        if (value == null || !value.isString() || Required.value(value.asString()).isBlank())
            throw new AssertionError("The metadata entry " + entry + " has no " + field);
        return Required.value(value.asString());
    }

    private static JsonNode load() throws IOException {
        try (InputStream in = ConfigurationMetadataTest.class.getResourceAsStream(METADATA)) {
            if (in == null) throw new AssertionError(METADATA + " must be on the classpath");
            return Required.value(JsonMapper.builder().build().readTree(in));
        }
    }

    private static JsonNode parse(String json) {
        return Required.value(JsonMapper.builder().build().readTree(json));
    }

    private static Set<String> propertiesKeys() throws IOException {
        var properties = new Properties();
        try (InputStream in = ConfigurationMetadataTest.class.getResourceAsStream("/application.properties")) {
            if (in == null) throw new AssertionError("application.properties must be on the classpath");
            properties.load(in);
        }
        Set<String> keys = new TreeSet<>();
        for (String key : properties.stringPropertyNames())
            if (BOOT_PREFIXES.stream().noneMatch(key::startsWith)) keys.add(key);
        return keys;
    }
}
