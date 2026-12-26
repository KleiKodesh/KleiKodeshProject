import java.nio.file.*;
import java.util.*;
import org.apache.lucene.codecs.*;
import org.apache.lucene.codecs.lucene104.Lucene104Codec;
import org.apache.lucene.codecs.lucene99.Lucene99HnswVectorsFormat;
import org.apache.lucene.document.*;
import org.apache.lucene.index.*;
import org.apache.lucene.store.FSDirectory;

/** The vector index of the tiny test pack, written as Pardes writes its own (VectorIndexBuilder.kt); see make_model.py. */
public class MakeIndex {
    public static void main(String[] a) throws Exception {
        Path out = Path.of(a[0], "pardes.vec.lucene");
        var config = new IndexWriterConfig().setOpenMode(IndexWriterConfig.OpenMode.CREATE).setUseCompoundFile(false);
        config.getMergePolicy().setNoCFSRatio(0);
        config.setCodec(new Lucene104Codec() {
            @Override public KnnVectorsFormat getKnnVectorsFormatForField(String field) { return new Lucene99HnswVectorsFormat(16, 100); }
        });
        try (var dir = FSDirectory.open(out); var writer = new IndexWriter(dir, config)) {
            int n = 0;
            for (String row : Files.readAllLines(Path.of(a[0], "vectors.tsv"))) {
                String[] c = row.split("\t");
                byte[] v = new byte[c.length - 3];
                for (int i = 0; i < v.length; i++) v[i] = Byte.parseByte(c[i + 3]);
                var d = new Document();
                d.add(new StoredField("line_id", Long.parseLong(c[0])));
                d.add(new IntPoint("line_id", Integer.parseInt(c[0])));
                d.add(new StoredField("book_id", Long.parseLong(c[1])));
                d.add(new IntPoint("book_id", Integer.parseInt(c[1])));
                d.add(new KnnByteVectorField(c[2].equals("1") ? "vec_base" : "vec", v, VectorSimilarityFunction.COSINE));
                writer.addDocument(d);
                n++;
            }
            writer.forceMerge(1);
            writer.setLiveCommitData(Map.of("pardes.model", "tiny-test-model", "pardes.dimension", "16", "pardes.lines", "" + n,
                "pardes.dbRelease", "v3-20260101000000").entrySet());
            writer.commit();
        }
        Files.deleteIfExists(out.resolve("write.lock"));
    }
}
